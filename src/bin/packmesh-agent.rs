use packmesh::{Packages, check_packages, valid_device};
use std::{env, error::Error, fs, net::SocketAddr, process::Command, time::Duration};

fn inventory(file: Option<&String>) -> Result<Packages, Box<dyn Error>> {
    let text = if let Some(path) = file {
        fs::read_to_string(path)?
    } else {
        let output = Command::new("pacman").arg("-Qq").output()?;
        if !output.status.success() {
            return Err(format!("pacman -Qq failed: {}", output.status).into());
        }
        String::from_utf8(output.stdout)?
    };
    Ok(text.lines().map(str::to_owned).collect())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if !(2..=3).contains(&args.len()) {
        return Err("usage: packmesh-agent IP:PORT DEVICE [INVENTORY]".into());
    }
    let address: SocketAddr = args[0].parse()?;
    let device = &args[1];
    if !address.ip().is_loopback() || !valid_device(device) {
        return Err("expected a loopback address and a valid device name".into());
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    let response = client
        .get(format!("http://{address}/v1/devices/{device}/packages"))
        .send()
        .await?
        .error_for_status()?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!("unexpected status: {}", response.status()).into());
    }
    let desired: Packages = response.json().await?;
    check_packages(&desired)?;
    let installed = inventory(args.get(2))?;
    let missing: Vec<_> = desired.difference(&installed).collect();
    println!("{}", serde_json::to_string(&missing)?);
    Ok(())
}
