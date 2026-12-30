$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$extension = Join-Path $root 'extension'
$manifest = Get-Content -LiteralPath "$extension\manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$files = @('manifest.json', 'webk.js', 'webk.css')
if ($manifest.version -notmatch '^\d+\.\d+\.\d+$' -or
    $manifest.manifest_version -ne 3 -or
    $manifest.permissions -or $manifest.host_permissions -or $manifest.background -or
    ($manifest.content_scripts.matches -join ',') -ne 'https://web.telegram.org/k/*') {
    throw 'Unexpected extension metadata. Check release permissions.'
}
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
if ((Get-Item -LiteralPath $dist -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'The release folder must be a local project directory.'
}
$archive = Join-Path $dist ("WebK-Media-" + $manifest.version + '.zip')
$inputFiles = $files | ForEach-Object { Join-Path $extension $_ }
Compress-Archive -LiteralPath $inputFiles -DestinationPath $archive -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
    if ($zip.Entries.Count -ne $files.Count) { throw 'Extra files in archive.' }
    foreach ($file in $files) {
        $entry = $zip.GetEntry($file)
        if (!$entry) { throw "Missing file: $file" }
        $reader = $entry.Open()
        $buffer = New-Object IO.MemoryStream
        try {
            $reader.CopyTo($buffer)
            $original = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $extension $file)))
            $packed = [Convert]::ToBase64String($buffer.ToArray())
            if ($packed -cne $original) { throw "Mismatched file: $file" }
        } finally {
            $buffer.Dispose()
            $reader.Dispose()
        }
    }
} finally {
    $zip.Dispose()
}
Write-Host "Verified $archive"
# Only remove older versions of this product after the new ZIP was verified.
foreach ($previous in Get-ChildItem -LiteralPath $dist -File) {
    if ($previous.DirectoryName -ne $dist -or
        ($previous.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $previous.Name -cnotmatch '^WebK-Media-([0-9]+\.[0-9]+\.[0-9]+)\.zip$') { continue }
    if ([version]$Matches[1] -lt [version]$manifest.version) {
        Remove-Item -LiteralPath $previous.FullName
        Write-Host "Removed old package $($previous.Name)"
    }
}
