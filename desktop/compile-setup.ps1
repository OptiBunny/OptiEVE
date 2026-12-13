#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Portable,
    [Parameter(Mandatory)][string]$ExpectedHash,
    [Parameter(Mandatory)][string]$OutputFile
)

# Invoked by package.ps1 with the just-built portable archive. Use the C#
# compiler already in PowerShell and Windows .NET Framework reference files.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess -or $ExpectedHash -cnotmatch '^[0-9a-f]{64}$') {
    throw 'Windows x64, 64-bit PowerShell and a portable SHA-256 are required.'
}
$framework = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET/Framework64/v4.0.30319'
$refs = foreach ($dll in @('mscorlib', 'System', 'System.Core', 'System.Windows.Forms', 'System.Drawing', 'System.IO.Compression')) {
    [Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile((Join-Path $framework "$dll.dll"))
}
$options = [Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::WindowsApplication)
$options = $options.WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release).
    WithDeterministic($true).WithPlatform([Microsoft.CodeAnalysis.Platform]::X64)
$trees = foreach ($file in 'Install.cs', 'Setup.cs') {
    $source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $file)).Replace("`r`n", "`n")
    [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText($source)
}
$trees += [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText(
    'internal static class Payload { public const string Hash = "' + $ExpectedHash + '"; }'
)
$compiler = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create(
    'OptiEVE-Desktop-Setup', [Microsoft.CodeAnalysis.SyntaxTree[]]$trees,
    [Microsoft.CodeAnalysis.MetadataReference[]]$refs, $options
)

# Hold the same file against replacement while the compiler reads the resource.
$guard = [IO.File]::OpenRead($Portable)
try {
    if ((Get-FileHash -InputStream $guard -Algorithm SHA256).Hash -ne $ExpectedHash) {
        throw 'Portable package verification failed.'
    }
    $resource = [Microsoft.CodeAnalysis.ResourceDescription]::new('OptiEVE.zip',
        [Func[IO.Stream]]{ [IO.File]::OpenRead($Portable) }, $false)
    $win32 = $compiler.CreateDefaultWin32Resources($true, $false, $null, $null)
    try {
        $stream = [IO.File]::Open($OutputFile, 'CreateNew', 'Write', 'None')
        try {
            $result = $compiler.Emit($stream, $null, $null, $win32,
                [Microsoft.CodeAnalysis.ResourceDescription[]]@($resource), $null,
                [Threading.CancellationToken]::None)
            if (!$result.Success) {
                foreach ($entry in $result.Diagnostics) { Write-Warning $entry.ToString() }
                throw 'Could not compile Windows Setup.'
            }
        } finally { $stream.Dispose() }
    } finally { $win32.Dispose() }
} finally { $guard.Dispose() }
