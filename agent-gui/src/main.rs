// No console window next to the app on Windows.
#![cfg_attr(windows, windows_subsystem = "windows")]

mod agent;
mod autostart;
mod i18n;
mod model;
mod tray;

use eframe::egui::{self, Color32, CornerRadius, Frame, Margin, RichText, Stroke};
use i18n::t;
use model::{Fix, Issue, Status, Tone};
use std::{
    sync::mpsc::{Receiver, Sender, channel},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const ICON: &[u8] = include_bytes!("../assets/icon.png");
const BG: Color32 = Color32::from_rgb(16, 17, 19);
const PANEL: Color32 = Color32::from_rgb(23, 24, 28);
const LINE: Color32 = Color32::from_rgb(43, 44, 50);
const MUTED: Color32 = Color32::from_rgb(165, 167, 179);
const FG: Color32 = Color32::from_rgb(240, 243, 246);
const WINE: Color32 = Color32::from_rgb(150, 42, 68);
const REFRESH: Duration = Duration::from_secs(60);

fn color(tone: Tone) -> Color32 {
    match tone {
        Tone::Ok => Color32::from_rgb(124, 218, 187),
        Tone::Unknown => MUTED,
        Tone::Warning => Color32::from_rgb(246, 188, 117),
        Tone::Error => Color32::from_rgb(255, 144, 158),
    }
}

/// Open a dashboard link. `model::dashboard` only builds http(s) URLs.
fn open_url(url: &str) {
    let mut cmd = agent::command(if cfg!(windows) {
        r"C:\Windows\explorer.exe".into()
    } else {
        "xdg-open".into()
    });
    cmd.arg(url);
    std::thread::spawn(move || cmd.status());
}

enum Reply {
    Status(agent::Result<Status>),
    Done(&'static str, agent::Result<()>),
}

#[derive(Default)]
struct Pairing {
    open: bool,
    server: String,
    device: String,
    code: String,
}

struct App {
    status: Option<agent::Result<Status>>,
    checked: Instant,
    refreshing: bool,
    busy: Option<&'static str>,
    message: Option<(Tone, String)>,
    pairing: Pairing,
    autostart: bool,
    logo: egui::TextureHandle,
    replies: Receiver<Reply>,
    sender: Sender<Reply>,
}

impl App {
    fn new(ctx: &egui::Context, icon: &egui::IconData) -> Self {
        ctx.set_theme(egui::Theme::Dark);
        ctx.all_styles_mut(|style| {
            let v = &mut style.visuals;
            v.panel_fill = BG;
            v.override_text_color = Some(FG);
            v.extreme_bg_color = BG;
            v.selection.bg_fill = WINE;
            for w in [
                &mut v.widgets.inactive,
                &mut v.widgets.hovered,
                &mut v.widgets.active,
            ] {
                w.corner_radius = CornerRadius::same(7);
                w.bg_stroke = Stroke::new(1.0, Color32::from_rgb(92, 95, 107));
            }
            v.widgets.inactive.weak_bg_fill = PANEL;
            v.widgets.inactive.bg_fill = PANEL;
            style.spacing.button_padding = egui::vec2(12.0, 7.0);
            style.spacing.item_spacing = egui::vec2(8.0, 8.0);
        });
        let size = [icon.width as usize, icon.height as usize];
        let image = egui::ColorImage::from_rgba_unmultiplied(size, &icon.rgba);
        let (sender, replies) = channel();
        let mut app = Self {
            status: None,
            checked: Instant::now(),
            refreshing: false,
            busy: None,
            message: None,
            pairing: Pairing::default(),
            autostart: autostart::enabled(),
            logo: ctx.load_texture("logo", image, egui::TextureOptions::LINEAR),
            replies,
            sender,
        };
        app.refresh(ctx);
        app
    }

    fn spawn(&self, ctx: &egui::Context, work: impl FnOnce() -> Reply + Send + 'static) {
        let (sender, ctx) = (self.sender.clone(), ctx.clone());
        std::thread::spawn(move || {
            let _ = sender.send(work());
            ctx.request_repaint();
        });
    }

    fn refresh(&mut self, ctx: &egui::Context) {
        if !self.refreshing {
            self.refreshing = true;
            self.checked = Instant::now();
            self.spawn(ctx, || Reply::Status(agent::status()));
        }
    }

    fn act(
        &mut self,
        ctx: &egui::Context,
        doing: &'static str,
        done: &'static str,
        work: impl FnOnce() -> agent::Result<()> + Send + 'static,
    ) {
        self.busy = Some(doing);
        self.message = None;
        self.spawn(ctx, move || Reply::Done(done, work()));
    }

    fn set(&mut self, ctx: &egui::Context, key: &'static str, value: &'static str) {
        self.act(
            ctx,
            t("Zapisuję…", "Saving…"),
            t(
                "Zapisano. Panel zobaczy zmianę po następnym raporcie.",
                "Saved. The dashboard updates after the next report.",
            ),
            move || agent::set(key, value),
        );
    }

    fn receive(&mut self, ctx: &egui::Context) {
        while let Ok(reply) = self.replies.try_recv() {
            match reply {
                Reply::Status(status) => {
                    self.refreshing = false;
                    self.status = Some(status);
                }
                Reply::Done(done, result) => {
                    self.busy = None;
                    self.message = Some(match result {
                        Ok(()) => {
                            self.pairing = Pairing::default();
                            (Tone::Ok, done.into())
                        }
                        Err(e) => (
                            Tone::Error,
                            format!("{}: {e}", t("Nie udało się", "Failed")),
                        ),
                    });
                    // A check started before the change would show the old state.
                    self.refreshing = false;
                    self.refresh(ctx);
                }
            }
        }
        if self.checked.elapsed() >= REFRESH && self.busy.is_none() {
            self.refresh(ctx);
        }
        // Wake an idle window for the next check.
        ctx.request_repaint_after(REFRESH);
    }

    fn header(&self, ui: &mut egui::Ui, status: Option<&Status>, tone: Tone) {
        ui.horizontal(|ui| {
            ui.image((self.logo.id(), egui::vec2(44.0, 44.0)));
            ui.vertical(|ui| {
                ui.spacing_mut().item_spacing.y = 2.0;
                let device = status.map(|s| s.device.as_str()).filter(|d| !d.is_empty());
                ui.label(
                    RichText::new(device.unwrap_or("PackMesh"))
                        .size(20.0)
                        .strong(),
                );
                ui.label(
                    RichText::new(model::summary(tone))
                        .color(color(tone))
                        .strong(),
                );
            });
        });
    }

    fn issue(&mut self, ui: &mut egui::Ui, issue: &Issue, status: &Status) {
        card(ui, |ui| {
            ui.label(RichText::new(issue.title).color(color(issue.tone)).strong());
            ui.label(RichText::new(issue.detail).color(MUTED));
            if let Some(command) = &issue.command {
                ui.label(RichText::new(command).monospace());
                if ui.button(t("Kopiuj polecenie", "Copy command")).clicked() {
                    ui.ctx().copy_text(command.clone());
                }
            }
            match issue.fix {
                Some(Fix::Set(key)) => {
                    let button = egui::Button::new(t("Włącz", "Turn on")).fill(WINE);
                    if ui.add_enabled(self.busy.is_none(), button).clicked() {
                        self.set(ui.ctx(), key, "on");
                    }
                }
                Some(Fix::Pair) => self.pair_form(ui, status),
                None => {}
            }
        });
    }

    fn pair_form(&mut self, ui: &mut egui::Ui, status: &Status) {
        let form = &mut self.pairing;
        if !form.open {
            form.open = true;
            form.server = status.server.clone();
            form.device = status.device.clone();
        }
        // An existing configuration is only re-paired, never pointed elsewhere.
        let fixed = !status.device.is_empty();
        for (label, value, hint, secret) in [
            (
                t("Adres serwera", "Server address"),
                &mut form.server,
                "https://packmesh.example.org",
                false,
            ),
            (
                t("Identyfikator urządzenia", "Device ID"),
                &mut form.device,
                "laptop",
                false,
            ),
            (t("Kod parowania", "Pairing code"), &mut form.code, "", true),
        ] {
            let label = ui.label(label);
            ui.add_enabled(
                secret || !fixed,
                egui::TextEdit::singleline(value)
                    .hint_text(hint)
                    .password(secret)
                    .desired_width(f32::INFINITY),
            )
            .labelled_by(label.id);
        }
        ui.label(
            RichText::new(t(
                "Agent będzie wysyłać listę pakietów. W trybie automatycznym może je też instalować.",
                "The agent will report installed packages. In automatic mode it can also install them.",
            ))
            .color(MUTED)
            .size(12.0),
        );
        let ready = [&form.server, &form.device, &form.code]
            .iter()
            .all(|v| !v.trim().is_empty());
        let button = egui::Button::new(t("Sparuj", "Pair")).fill(WINE);
        if ui
            .add_enabled(ready && self.busy.is_none(), button)
            .clicked()
        {
            let server = form.server.trim().trim_end_matches('/').to_owned();
            let device = form.device.trim().to_owned();
            let code = std::mem::take(&mut form.code);
            self.act(
                ui.ctx(),
                t(
                    "Paruję i wysyłam pierwszy raport…",
                    "Pairing and sending the first report…",
                ),
                t("Urządzenie sparowane.", "Device paired."),
                move || agent::pair(&server, &device, code.trim()),
            );
        }
    }

    fn settings(&mut self, ui: &mut egui::Ui, s: &Status) {
        card(ui, |ui| {
            ui.label(RichText::new(t("Ustawienia", "Settings")).strong());
            if s.configurable && !s.device.is_empty() {
                for (key, label, value, enabled) in [
                    (
                        "timer",
                        t("Automatyczna synchronizacja", "Background sync"),
                        s.polling,
                        true,
                    ),
                    (
                        "system",
                        t("Raport systemu", "System report"),
                        s.report_system,
                        true,
                    ),
                    (
                        "health",
                        t(
                            "Kontrola aktualizacji i podatności",
                            "Update and vulnerability checks",
                        ),
                        s.report_health,
                        s.report_system,
                    ),
                ] {
                    let mut on = value;
                    let toggle = egui::Checkbox::new(&mut on, label);
                    if ui
                        .add_enabled(enabled && self.busy.is_none(), toggle)
                        .changed()
                    {
                        self.set(ui.ctx(), key, if on { "on" } else { "off" });
                    }
                }
                if s.report_system {
                    if s.health_local.is_none() {
                        ui.label(
                            RichText::new(t(
                                "O kontroli decyduje panel. Zmiana tutaj ma pierwszeństwo.",
                                "The dashboard controls these checks. A change here takes precedence.",
                            ))
                            .color(MUTED)
                            .size(12.0),
                        );
                    } else {
                        let button = egui::Button::new(t(
                            "Kontrola według ustawień panelu",
                            "Use the dashboard setting for checks",
                        ));
                        if ui.add_enabled(self.busy.is_none(), button).clicked() {
                            self.set(ui.ctx(), "health", "panel");
                        }
                    }
                }
            }
            if let Some(value) = s.panel_winget {
                let mut on = value;
                let toggle = egui::Checkbox::new(
                    &mut on,
                    t(
                        "Pozwól panelowi instalować pakiety WinGet",
                        "Let the dashboard install WinGet packages",
                    ),
                );
                if ui.add_enabled(self.busy.is_none(), toggle).changed() {
                    self.act(
                        ui.ctx(),
                        t(
                            "Czekam na zgodę administratora…",
                            "Waiting for administrator approval…",
                        ),
                        t(
                            "Zapisano. Panel zobaczy zmianę po następnym raporcie.",
                            "Saved. The dashboard updates after the next report.",
                        ),
                        move || agent::set_panel_winget(on),
                    );
                }
                ui.label(
                    RichText::new(t(
                        "Osoby zarządzające panelem i programy na tym koncie będą mogły instalować dowolne pakiety WinGet z uprawnieniami systemu. Nie dotyczy Chocolatey ani odinstalowywania.",
                        "Dashboard administrators and programs on this account will be able to install any WinGet package with system rights. Does not cover Chocolatey or uninstalling.",
                    ))
                    .color(MUTED)
                    .size(12.0),
                );
            }
            let mut on = self.autostart;
            let label = t("Ikona w zasobniku po zalogowaniu", "Tray icon at sign-in");
            if ui.checkbox(&mut on, label).changed() {
                let result = autostart::set(on);
                self.autostart = autostart::enabled();
                self.message = match result {
                    Ok(()) if on => {
                        start_tray();
                        None
                    }
                    Ok(()) => Some((
                        Tone::Ok,
                        t(
                            "Ikona nie pojawi się po następnym zalogowaniu.",
                            "The icon will not appear at the next sign-in.",
                        )
                        .into(),
                    )),
                    Err(e) => Some((Tone::Error, e.to_string())),
                };
            }
        });
    }

    fn footer(&mut self, ui: &mut egui::Ui, s: &Status) {
        let url = model::dashboard(s);
        let idle = self.busy.is_none();
        ui.horizontal_wrapped(|ui| {
            let sync = egui::Button::new(t("Synchronizuj teraz", "Sync now"));
            if ui
                .add_enabled(idle && url.is_some() && s.problem.is_none(), sync)
                .on_hover_text(t(
                    "Wysyła raport. Nie instaluje ani nie usuwa pakietów.",
                    "Sends a report. Installs and removes nothing.",
                ))
                .clicked()
            {
                let status = s.clone();
                self.act(
                    ui.ctx(),
                    t("Wysyłam raport…", "Sending the report…"),
                    t("Raport wysłany.", "Report sent."),
                    move || agent::sync(&status),
                );
            }
            if let Some(url) = &url
                && ui.button(t("Panel WWW", "Dashboard")).clicked()
            {
                open_url(url);
            }
            let refresh = egui::Button::new(t("Odśwież", "Refresh"));
            if ui.add_enabled(idle && !self.refreshing, refresh).clicked() {
                self.refresh(ui.ctx());
            }
        });
        let mut line = format!("Agent {} · {}", s.version, s.platform);
        if let Some(at) = s.last_run {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_secs());
            line += &format!(
                " · {} {}",
                t("ostatnie sprawdzenie:", "last check:"),
                model::ago(now, at)
            );
        }
        ui.label(RichText::new(line).color(MUTED).size(12.0));
    }
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        self.receive(ui.ctx());
        let (status, error) = match &self.status {
            Some(Ok(s)) => (Some(s.clone()), None),
            Some(Err(e)) => (None, Some(e.clone())),
            None => (None, None),
        };
        let tone = if error.is_some() {
            Tone::Error
        } else {
            model::tone(status.as_ref())
        };
        egui::CentralPanel::default()
            .frame(Frame::new().fill(BG).inner_margin(Margin::same(18)))
            .show(ui, |ui| {
                egui::ScrollArea::vertical().show(ui, |ui| {
                    self.header(ui, status.as_ref(), tone);
                    ui.add_space(6.0);
                    if let Some(doing) = self.busy {
                        ui.horizontal(|ui| {
                            ui.spinner();
                            ui.label(RichText::new(doing).color(MUTED));
                        });
                    }
                    if let Some((tone, text)) = &self.message {
                        ui.label(RichText::new(text).color(color(*tone)));
                    }
                    if let Some(error) = &error {
                        card(ui, |ui| {
                            ui.label(RichText::new(error).color(color(Tone::Error)));
                            if ui.button(t("Spróbuj ponownie", "Try again")).clicked() {
                                self.refresh(ui.ctx());
                            }
                        });
                    }
                    if let Some(s) = &status {
                        for issue in model::issues(s) {
                            self.issue(ui, &issue, s);
                        }
                        self.settings(ui, s);
                        self.footer(ui, s);
                    }
                });
            });
    }
}

fn card(ui: &mut egui::Ui, content: impl FnOnce(&mut egui::Ui)) {
    Frame::new()
        .fill(PANEL)
        .stroke(Stroke::new(1.0, LINE))
        .corner_radius(10)
        .inner_margin(Margin::same(14))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            content(ui);
        });
}

fn start_tray() {
    // A second instance exits on its own, see `single_tray`.
    if let Ok(exe) = std::env::current_exe()
        && let Ok(mut child) = agent::command(exe).arg("--tray").spawn()
    {
        std::thread::spawn(move || child.wait());
    }
}

/// Hold a per-user lock for the tray's lifetime. `None` means one already runs.
fn single_tray() -> Option<std::fs::File> {
    let dir = std::env::var_os(if cfg!(windows) {
        "LOCALAPPDATA"
    } else {
        "XDG_RUNTIME_DIR"
    })?;
    let file = std::fs::File::create(std::path::Path::new(&dir).join("packmesh-tray.lock")).ok()?;
    file.try_lock().ok()?;
    Some(file)
}

fn main() -> Result<(), String> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["--version"] => {
            println!("packmesh-gui {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        [mode @ ("--tray" | "--tray-auto")] => {
            // Started by the system for every user: respect an opt-out and
            // stay away from accounts that never paired.
            if mode == "--tray-auto"
                && (!autostart::enabled()
                    || agent::status().is_ok_and(|s| s.problem.as_deref() == Some("unconfigured")))
            {
                return Ok(());
            }
            // Resolve now: after a package upgrade the running file is gone.
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let Some(_lock) = single_tray() else {
                return Ok(());
            };
            return tray::run(exe);
        }
        [] => {}
        _ => return Err("usage: packmesh-gui [--tray | --version]".into()),
    }
    // Show the icon right after installation, not only at the next sign-in.
    if cfg!(windows) && autostart::enabled() {
        start_tray();
    }
    let icon = eframe::icon_data::from_png_bytes(ICON).map_err(|e| e.to_string())?;
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("PackMesh")
            .with_app_id("packmesh")
            .with_inner_size([460.0, 640.0])
            .with_min_inner_size([360.0, 420.0])
            .with_icon(icon.clone()),
        ..eframe::NativeOptions::default()
    };
    eframe::run_native(
        "packmesh",
        options,
        Box::new(move |cc| Ok(Box::new(App::new(&cc.egui_ctx, &icon)))),
    )
    .map_err(|e| e.to_string())
}
