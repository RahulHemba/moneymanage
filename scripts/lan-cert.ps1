# One-off certificates for testing on your phone over Wi-Fi.
# The signing (CA) key is deleted right after use, so the CA you install on the phone can never sign anything else.
# Nothing is added to Windows trust. Run again if the PC's IP address changes.
param([Parameter(Mandatory)][string]$Ip)
$ErrorActionPreference = 'Stop'
$dir = Join-Path (Split-Path $PSScriptRoot) '.cache\lan'
New-Item -ItemType Directory -Force $dir | Out-Null

$common = @{ CertStoreLocation = 'Cert:\CurrentUser\My'; KeyAlgorithm = 'RSA'; KeyLength = 2048; HashAlgorithm = 'SHA256'; NotAfter = (Get-Date).AddDays(30) }
$ca = New-SelfSignedCertificate @common -Type Custom -Subject "CN=Money manage LAN test $(Get-Date -Format yyyy-MM-dd)" `
  -KeyUsage CertSign, CRLSign -TextExtension @('2.5.29.19={critical}{text}ca=1&pathlength=0')
$leaf = New-SelfSignedCertificate @common -Type Custom -Subject "CN=$Ip" -Signer $ca -KeyUsage DigitalSignature, KeyEncipherment `
  -KeyExportPolicy Exportable -TextExtension @("2.5.29.17={text}IPAddress=$Ip", '2.5.29.37={text}1.3.6.1.5.5.7.3.1')

$pass = [guid]::NewGuid().ToString('N')
Export-PfxCertificate -Cert $leaf -FilePath "$dir\server.pfx" -Password (ConvertTo-SecureString $pass -AsPlainText -Force) | Out-Null
Export-Certificate -Cert $ca -FilePath "$dir\ca.crt" | Out-Null
[IO.File]::WriteAllText("$dir\server.json", (@{ ip = $Ip; passphrase = $pass } | ConvertTo-Json))

Remove-Item "Cert:\CurrentUser\My\$($leaf.Thumbprint)" -DeleteKey
Remove-Item "Cert:\CurrentUser\My\$($ca.Thumbprint)" -DeleteKey
Get-ChildItem Cert:\CurrentUser\CA | Where-Object Thumbprint -eq $ca.Thumbprint | Remove-Item
"certificates for $Ip written to $dir"
