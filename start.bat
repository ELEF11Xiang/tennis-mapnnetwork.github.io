@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$port = Get-NetTCPConnection -LocalPort 8010 -State Listen -ErrorAction SilentlyContinue; if (-not $port) { Start-Process -FilePath 'python' -ArgumentList '-m','http.server','8010','--bind','127.0.0.1' -WorkingDirectory '%~dp0' -WindowStyle Hidden }; for ($i = 0; $i -lt 40; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8010/' -TimeoutSec 1; if ($r.StatusCode -eq 200) { break } } catch {}; Start-Sleep -Milliseconds 250 }; Start-Process 'http://127.0.0.1:8010/'"
endlocal
