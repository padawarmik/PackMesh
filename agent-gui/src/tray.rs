//! Tray icon. The window is a separate process, so the icon stays light and
//! closing the window never ends monitoring.
use crate::{
    agent,
    i18n::t,
    model::{Status, Tone, conflict, dashboard, summary, tone},
};
use std::{
    path::PathBuf,
    process::Child,
    sync::mpsc::{Receiver, RecvTimeoutError, channel},
    time::{Duration, Instant},
};

const REFRESH: Duration = Duration::from_secs(120);

#[derive(Clone, Copy)]
pub enum Event {
    Open,
    Sync,
    Dashboard,
    Quit,
}

#[derive(Clone, PartialEq)]
pub struct View {
    pub tone: Tone,
    pub text: String,
    pub linked: bool,
    /// The user has to decide something.
    pub attention: bool,
}

impl View {
    fn new(status: &agent::Result<Status>) -> Self {
        match status {
            Ok(s) => {
                let tone = tone(Some(s));
                let name = if s.device.is_empty() {
                    "PackMesh"
                } else {
                    &s.device
                };
                let attention = !s.config_conflicts.is_empty();
                let state = if attention {
                    conflict(s)
                } else {
                    summary(tone).into()
                };
                Self {
                    tone,
                    text: format!("{name}: {state}"),
                    linked: dashboard(s).is_some(),
                    attention,
                }
            }
            Err(e) => Self {
                tone: Tone::Error,
                text: e.clone(),
                linked: false,
                attention: false,
            },
        }
    }

    pub fn initial() -> Self {
        Self {
            tone: Tone::Unknown,
            text: summary(Tone::Unknown).into(),
            linked: false,
            attention: false,
        }
    }
}

/// Menu entries shared by both platforms; `None` is a separator.
pub fn menu(view: &View) -> [Option<(&'static str, bool, Event)>; 5] {
    [
        Some((t("openPackmesh"), true, Event::Open)),
        Some((t("syncNow"), view.linked, Event::Sync)),
        Some((t("openDashboard"), view.linked, Event::Dashboard)),
        None,
        Some((t("quit"), true, Event::Quit)),
    ]
}

/// Refresh the status and handle events until the user quits.
fn worker(exe: PathBuf, events: Receiver<Event>, show: impl Fn(View)) {
    let mut window: Option<Child> = None;
    let mut status = agent::status();
    show(View::new(&status));
    let mut checked = Instant::now();
    loop {
        let mut stale = checked.elapsed() >= REFRESH;
        match events.recv_timeout(Duration::from_secs(1)) {
            Ok(Event::Quit) | Err(RecvTimeoutError::Disconnected) => return,
            Ok(Event::Open) if window.is_none() => {
                window = agent::command(exe.clone()).spawn().ok();
            }
            Ok(Event::Open) => {}
            Ok(Event::Sync) => {
                if let Ok(s) = &status {
                    show(View {
                        tone: Tone::Unknown,
                        text: t("syncing").into(),
                        linked: false,
                        attention: false,
                    });
                    let result = agent::sync(s);
                    status = agent::status();
                    checked = Instant::now();
                    show(match result {
                        Ok(()) => View::new(&status),
                        Err(e) => View {
                            text: format!("{}: {e}", t("syncFailed")),
                            tone: Tone::Error,
                            ..View::new(&status)
                        },
                    });
                }
                continue;
            }
            Ok(Event::Dashboard) => {
                if let Some(url) = status.as_ref().ok().and_then(dashboard) {
                    crate::open_url(&url);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
        // Settings may have changed in the window.
        if window
            .as_mut()
            .is_some_and(|w| !matches!(w.try_wait(), Ok(None)))
        {
            window = None;
            stale = true;
        }
        if stale {
            status = agent::status();
            checked = Instant::now();
            show(View::new(&status));
        }
    }
}

/// RGBA icon with a status dot in the corner, or a larger one with an exclamation mark.
pub fn icon(tone: Tone, attention: bool) -> (Vec<u8>, u32) {
    let image = eframe::icon_data::from_png_bytes(crate::ICON).expect("embedded icon");
    let (mut rgba, size) = (image.rgba, image.width);
    let dot = match tone {
        Tone::Ok => [124, 218, 187],
        Tone::Unknown => [165, 167, 179],
        Tone::Warning => [246, 188, 117],
        Tone::Error => [255, 84, 84],
    };
    let radius = size as f32 * if attention { 0.34 } else { 0.22 };
    let center = size as f32 - radius - 1.0;
    for (i, pixel) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (
            (i as u32 % size) as f32 + 0.5,
            (i as u32 / size) as f32 + 0.5,
        );
        let distance = (x - center).hypot(y - center);
        // A dark ring keeps the dot apart from the wine-red mesh.
        let (dx, dy) = ((x - center).abs() / radius, (y - center) / radius);
        let mark = dx <= 0.17 && ((-0.68..=0.2).contains(&dy) || (0.4..=0.72).contains(&dy));
        if distance <= radius {
            pixel[..3].copy_from_slice(if attention && mark {
                &[255, 255, 255]
            } else {
                &dot
            });
            pixel[3] = 255;
        } else if distance <= radius + size as f32 * 0.05 {
            *pixel = [11, 11, 13, 255];
        }
    }
    (rgba, size)
}

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use ksni::{MenuItem, ToolTip, blocking::TrayMethods, menu::StandardItem};
    use std::sync::mpsc::Sender;

    struct Tray {
        view: View,
        events: Sender<Event>,
    }

    impl ksni::Tray for Tray {
        fn id(&self) -> String {
            "packmesh".into()
        }
        fn title(&self) -> String {
            "PackMesh".into()
        }
        /// Desktops show an icon that needs attention even if it is usually hidden.
        fn status(&self) -> ksni::Status {
            if self.view.attention {
                ksni::Status::NeedsAttention
            } else {
                ksni::Status::Active
            }
        }
        fn attention_icon_pixmap(&self) -> Vec<ksni::Icon> {
            self.icon_pixmap()
        }
        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            let (mut data, size) = icon(self.view.tone, self.view.attention);
            for pixel in data.as_chunks_mut::<4>().0 {
                pixel.rotate_right(1); // RGBA to ARGB
            }
            vec![ksni::Icon {
                width: size as i32,
                height: size as i32,
                data,
            }]
        }
        fn tool_tip(&self) -> ToolTip {
            ToolTip {
                title: "PackMesh".into(),
                description: self.view.text.clone(),
                ..ToolTip::default()
            }
        }
        fn activate(&mut self, _: i32, _: i32) {
            let _ = self.events.send(Event::Open);
        }
        fn menu(&self) -> Vec<MenuItem<Self>> {
            let mut items = vec![
                StandardItem {
                    label: self.view.text.replace('_', "__"),
                    enabled: false,
                    ..StandardItem::default()
                }
                .into(),
                MenuItem::Separator,
            ];
            items.extend(menu(&self.view).into_iter().map(|item| {
                match item {
                    None => MenuItem::Separator,
                    Some((label, enabled, event)) => StandardItem {
                        label: label.into(),
                        enabled,
                        activate: Box::new(move |tray: &mut Self| {
                            let _ = tray.events.send(event);
                        }),
                        ..StandardItem::default()
                    }
                    .into(),
                }
            }));
            items
        }
    }

    pub fn run(exe: PathBuf) -> Result<(), String> {
        let (events, inbox) = channel();
        let handle = Tray {
            view: View::initial(),
            events,
        }
        // At sign-in the icon may start before the desktop shell.
        .assume_sni_available(true)
        .spawn()
        .map_err(|e| e.to_string())?;
        worker(exe, inbox, |view| {
            handle.update(|tray| tray.view = view);
        });
        Ok(())
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ptr::{null, null_mut};
    use tray_icon::{
        Icon, MouseButton, TrayIconBuilder, TrayIconEvent,
        menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, MSG, MWMO_INPUTAVAILABLE, MsgWaitForMultipleObjectsEx, PM_REMOVE,
        PeekMessageW, QS_ALLINPUT, TranslateMessage,
    };

    fn image(view: &View) -> Result<Icon, String> {
        let (rgba, size) = icon(view.tone, view.attention);
        Icon::from_rgba(rgba, size, size).map_err(|e| e.to_string())
    }

    pub fn run(exe: PathBuf) -> Result<(), String> {
        let error = |e: &dyn std::fmt::Display| e.to_string();
        let view = View::initial();
        let state = MenuItem::new(&view.text, false, None);
        let items = Menu::new();
        items.append(&state).map_err(|e| error(&e))?;
        items
            .append(&PredefinedMenuItem::separator())
            .map_err(|e| error(&e))?;
        let mut entries = Vec::new();
        for entry in menu(&view) {
            let Some((label, enabled, event)) = entry else {
                items
                    .append(&PredefinedMenuItem::separator())
                    .map_err(|e| error(&e))?;
                continue;
            };
            let item = MenuItem::new(label, enabled, None);
            items.append(&item).map_err(|e| error(&e))?;
            entries.push((item, event));
        }
        let tray = TrayIconBuilder::new()
            .with_menu(Box::new(items))
            .with_menu_on_left_click(false)
            .with_tooltip("PackMesh")
            .with_icon(image(&view)?)
            .build()
            .map_err(|e| error(&e))?;
        let (events, inbox) = channel();
        let (views, shown) = channel();
        // The icon belongs to this thread; only the agent calls run elsewhere.
        let work = std::thread::spawn(move || worker(exe, inbox, |v| drop(views.send(v))));
        while !work.is_finished() {
            // SAFETY: `msg` is a valid out-pointer for this thread's own queue.
            unsafe {
                MsgWaitForMultipleObjectsEx(0, null(), 250, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                let mut msg: MSG = std::mem::zeroed();
                while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
            while let Ok(clicked) = MenuEvent::receiver().try_recv() {
                if let Some((_, event)) = entries.iter().find(|(i, _)| *i.id() == clicked.id) {
                    let _ = events.send(*event);
                }
            }
            while let Ok(event) = TrayIconEvent::receiver().try_recv() {
                if let TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } = event
                {
                    let _ = events.send(Event::Open);
                }
            }
            while let Ok(view) = shown.try_recv() {
                state.set_text(&view.text);
                for (entry, (item, _)) in menu(&view).into_iter().flatten().zip(&entries) {
                    item.set_enabled(entry.1);
                }
                let tip: String = format!("PackMesh · {}", view.text)
                    .chars()
                    .take(120)
                    .collect();
                let _ = tray.set_tooltip(Some(tip));
                let _ = tray.set_icon(Some(image(&view)?));
            }
        }
        Ok(())
    }
}

pub use imp::run;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_dot_changes_only_its_corner() {
        let (ok, size) = icon(Tone::Ok, false);
        let (error, _) = icon(Tone::Error, false);
        assert_eq!(ok.len(), (size * size * 4) as usize);
        let top = ok.len() / 2;
        assert_eq!(ok[..top], error[..top]);
        assert_ne!(ok, error);
        assert_ne!(error, icon(Tone::Error, true).0);
    }

    #[test]
    fn actions_need_a_paired_device() {
        let labels = |linked| {
            let view = View {
                linked,
                ..View::initial()
            };
            menu(&view).into_iter().flatten().filter(|e| e.1).count()
        };
        assert_eq!((labels(false), labels(true)), (2, 4));
    }
}
