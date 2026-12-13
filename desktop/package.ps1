#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$RuntimeArchive,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$WithSetup
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

# electron-v45.6.1-win32-x64.zip from the Electron release.
$runtimeSHA256 = 'e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d'
$appFiles = @('package.json', 'main.mjs', 'ui/index.html', 'ui/renderer.js', 'ui/style.css', 'notices.txt')
$zipName = 'OptiEVE-windows-x64.zip'
if ($WithSetup) {
    if ($PSVersionTable.PSVersion -lt [version]'7.4' -or ![Environment]::Is64BitProcess) {
        throw 'Use 64-bit PowerShell 7.4 or newer for Windows Setup.'
    }
    $zipName = 'OptiEVE-Desktop-Portable.zip'
}
$source = [IO.Path]::GetDirectoryName($PSScriptRoot)
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source

foreach ($path in @($RuntimeArchive, $OutputDirectory)) {
    if ($path -notmatch '^[a-z]:[\\/][^:*?"<>|]+$') {
        throw 'Supply absolute local paths on Windows.'
    }
}

function Write-OptiEVEEntry($Archive, $Name, $Timestamp, $SourceStream) {
    try {
        $entry = $Archive.CreateEntry($Name)
        $entry.LastWriteTime = $Timestamp
        $destination = $entry.Open()
        try { $SourceStream.CopyTo($destination) } finally { $destination.Dispose() }
    } finally { $SourceStream.Dispose() }
}

# Windows creates the build folder with its own inheritable ACL. Do not rely
# on the permissions of a destination chosen by the caller. A sibling stage
# keeps publication on the same volume and reserves the final name by rename.
function New-OptiEVEBuildStage([string]$OutputPath) {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($id)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $id, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    $path = [IO.Path]::Combine([IO.Path]::GetDirectoryName($OutputPath), '.optieve-' + [guid]::NewGuid().ToString('N'))
    if ([IO.Directory]::Exists($path)) { throw 'Build stage already exists.' }
    if ($PSVersionTable.PSEdition -eq 'Core') {
        [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($path), $acl)
    } else {
        [void][IO.Directory]::CreateDirectory($path, $acl)
    }
    $actual = Get-Acl -LiteralPath $path
    $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -or
        !$actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]) -ne $id -or
        $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $id -or
        $rules[0].InheritanceFlags -ne 'ContainerInherit, ObjectInherit' -or
        [IO.Directory]::GetFileSystemEntries($path).Length) {
        throw 'A private, empty Windows build directory is required.'
    }
    return $path
}

# Verify the same open stream we package. Never unpack the runtime over a
# working installation or enumerate a working directory for distributable files.
$stream = [IO.File]::OpenRead($RuntimeArchive)
try {
    $digest = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
    if ($digest -ne $runtimeSHA256) { throw 'Incorrect Electron runtime SHA-256.' }
    $stream.Position = 0
    $runtime = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
    try {
        $inputs = @{}
        # Check real paths (including Windows short names) and require a new destination.
        $reserve = @'
const fs = require('node:fs'), path = require('node:path');
const [root, output] = process.argv.slice(1);
for (let dir = path.dirname(output); ; dir = path.dirname(dir)) {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) process.exit(1);
  if (dir === path.dirname(dir)) break;
}
const target = path.join(fs.realpathSync.native(path.dirname(output)), path.basename(output));
const relative = path.relative(fs.realpathSync.native(root), target);
if (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)) process.exit(1);
if (fs.lstatSync(target, { throwIfNoEntry: false })) process.exit(1);
'@
        $OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory).TrimEnd('\')
        & $node -e $reserve -- $source $OutputDirectory
        if ($LASTEXITCODE -ne 0) { throw 'Use a new directory outside the checkout with an existing, unlinked parent.' }
        $stage = New-OptiEVEBuildStage $OutputDirectory
        $app = [IO.Path]::Combine($stage, 'app')
        & $node ([IO.Path]::Combine($PSScriptRoot, 'build.mjs')) $app
        if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }

        # Do not silently include new bundle outputs. Review changes to the
        # package contract whenever the build starts emitting another asset.
        $validate = @'
const fs = require('node:fs'), path = require('node:path');
const [root, ...files] = process.argv.slice(1);
const expected = new Set([...files, 'ui']);
for (const name of ['', ...expected]) {
  const stat = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
  if (name === '' || name === 'ui') {
    if (!stat?.isDirectory()) process.exit(1);
  } else if (!stat?.isFile() || stat.nlink !== 1 || !stat.size) {
    process.exit(1);
  }
}
for (const dir of ['', 'ui']) {
  for (const entry of fs.readdirSync(path.join(root, dir))) {
    if (!expected.delete(path.posix.join(dir, entry))) process.exit(1);
  }
}
if (expected.size) process.exit(1);
for (const name of files) {
  const bytes = fs.readFileSync(path.join(root, name));
  console.log(require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
}
'@
        $verified = @(& $node -e $validate -- $app @appFiles)
        if ($LASTEXITCODE -ne 0 -or $verified.Count -ne $appFiles.Count) { throw 'Desktop bundle contract failed.' }

        # Capture every input before writing any entry. Deny writes and
        # replacement, verify that exact stream and hand it to the ZIP writer.
        for ($i = 0; $i -lt $appFiles.Count; $i++) {
            $name = $appFiles[$i]
            $held = [IO.File]::Open([IO.Path]::Combine($app, $name), 'Open', 'Read', 'Read')
            $inputs[$name] = $held
            if ((Get-FileHash -InputStream $held -Algorithm SHA256).Hash -ne $verified[$i]) {
                throw 'Desktop build bytes changed before packaging.'
            }
            $held.Position = 0
        }

        $file = [IO.Path]::Combine($stage, $zipName)
        $partial = "$file.partial"
        $zip = [IO.Compression.ZipFile]::Open($partial, [IO.Compression.ZipArchiveMode]::Create)
        try {
            # Keep all runtime libraries, locales and license notices.
            foreach ($entry in $runtime.Entries) {
                $name = $entry.FullName
                if ($name -ceq 'resources/default_app.asar') { continue }
                if ($name -ceq 'electron.exe') { $name = 'OptiEVE.exe' }
                Write-OptiEVEEntry $zip $name $entry.LastWriteTime ($entry.Open())
            }
            $timestamp = $runtime.GetEntry('electron.exe').LastWriteTime
            foreach ($name in $appFiles) {
                Write-OptiEVEEntry $zip "resources/app/$name" $timestamp $inputs[$name]
            }
        } finally { $zip.Dispose() }
        $hash = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
        function Write-OptiEVEChecksum([string]$Path, [string]$Digest, [string]$Name) {
            $out = [IO.File]::Open($Path, 'CreateNew', 'Write', 'None')
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes("$Digest  $Name`n")
                $out.Write($bytes, 0, $bytes.Length)
            } finally { $out.Dispose() }
        }
        Write-OptiEVEChecksum "$file.sha256.partial" $hash $zipName
        if ($WithSetup) {
            $setupName = 'OptiEVE-Desktop-Setup.exe'
            $setup = [IO.Path]::Combine($stage, $setupName)
            & (Join-Path $PSScriptRoot 'compile-setup.ps1') -Portable $partial -ExpectedHash $hash -OutputFile "$setup.partial"
            $setupHash = (Get-FileHash -LiteralPath "$setup.partial" -Algorithm SHA256).Hash.ToLowerInvariant()
            Write-OptiEVEChecksum "$setup.sha256.partial" $setupHash $setupName
        }
        [IO.File]::Move($partial, $file)
        [IO.File]::Move("$file.sha256.partial", "$file.sha256")
        if ($WithSetup) {
            [IO.File]::Move("$setup.partial", $setup)
            [IO.File]::Move("$setup.sha256.partial", "$setup.sha256")
        }
        [IO.Directory]::Move($stage, $OutputDirectory)
        if ($WithSetup) { Write-Output "$setupHash  $setupName" }
        Write-Output "$hash  $zipName"
    } finally {
        foreach ($held in $inputs.Values) { $held.Dispose() }
        $runtime.Dispose()
    }
} finally { $stream.Dispose() }
