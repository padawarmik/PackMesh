// Keep the release and its reviewed setup.ps1 digest together.
const url = "https://github.com/padawarmik/PackMesh/releases/download/v0.10.4/install.ps1";
const sha256 = "aa68e57db30eae0aadff9c3cc48991f691bab365f84351ec4f66242f0c48c4aa";

export function windowsInstall(origin: string, device: string) {
  // Match Check-Target before embedding arguments in either PowerShell process.
  if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(origin) || !/^[a-zA-Z0-9_-]{1,64}$/.test(device)) return null;

  const install = [
    `$ErrorActionPreference='Stop'`,
    String.raw`$file=Join-Path 'C:\Program Files' ([guid]::NewGuid().ToString() + '.ps1')`,
    `try { Invoke-WebRequest -UseBasicParsing '${url}' -OutFile $file`,
    `if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne '${sha256}') { throw 'Invalid installer hash' }`,
    `& $file -Server '${origin}' -Device '${device}' -UserSid @SID@ } finally { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }`,
  ].join('; ');
  // Pass only the original user's SID into the elevated command, never the pairing code.
  const args = install.replaceAll("'", "''").replace('@SID@', "' + $id.User.Value + '");
  return [
    `& { $ErrorActionPreference='Stop'`,
    `$id=[Security.Principal.WindowsIdentity]::GetCurrent()`,
    `if ([Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use a non-elevated terminal' }`,
    String.raw`$p=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList ('-NoProfile -Command "${args}"')`,
    `if ($p.ExitCode -ne 0) { throw 'Machine setup failed' }`,
    String.raw`& 'C:\Program Files\PackMesh\packmesh-agent.exe' provision '${origin}' '${device}'`,
    `if ($LASTEXITCODE) { throw 'Provisioning failed' } }`,
  ].join('; ');
}
