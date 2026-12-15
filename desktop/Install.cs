using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// A current-user install consists of a fixed set of program files. Nothing in
// the application profile is an input to Setup, including during an upgrade.
internal sealed class Install
{
    internal const string Name = "OptiEVE Desktop";
    internal const string Receipt = "OptiEVE.install";
    internal const string Executable = "OptiEVE.exe";
    internal readonly string Destination;
    internal readonly string Shortcut;
    private readonly string parent;
    private readonly string menu;
    private const long Limit = 640L * 1024 * 1024;

    internal Install(string local, string programs)
    {
        CheckDirectory(local);
        parent = Path.Combine(local, "Programs");
        Destination = Path.Combine(parent, Name);
        menu = programs;
        Shortcut = Path.Combine(programs, Name + ".lnk");
    }

    internal bool CanAddShortcut
    {
        get { return Directory.Exists(menu) && !File.Exists(Shortcut) && !Directory.Exists(Shortcut); }
    }

    private bool PublishShortcut(string pendingLink)
    {
        // Another item can take the name after the initial check. Never
        // overwrite it or report a failed installation of a verified app.
        try { File.Move(pendingLink, Shortcut); return true; }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    private static string CleanStagedShortcut(string path, string expectedHash)
    {
        // An unavailable or changed staging file must not mask the install
        // result. Only delete the shortcut whose exact bytes we prepared.
        try
        {
            if (FileHash(path) == expectedHash)
            {
                File.Delete(path);
                return null;
            }
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (InvalidDataException) { }
        return Path.GetFileName(path);
    }

    internal static Stream Embedded()
    {
        return typeof(Install).Assembly.GetManifestResourceStream("OptiEVE.zip");
    }

    private static void Require(bool ok)
    {
        if (!ok) throw new InvalidDataException("Setup could not verify the package or installation.");
    }

    internal static string Hash(Stream stream)
    {
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }

    private static string FileHash(string file)
    {
        Require((File.GetAttributes(file) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == 0);
        using (var input = File.OpenRead(file)) return Hash(input);
    }

    internal static void CheckDirectory(string path)
    {
        Require(!String.IsNullOrEmpty(path) && Regex.IsMatch(path, @"^[A-Za-z]:\\[^:]+$") &&
            String.Equals(path, Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase));
        for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent)
            Require((File.GetAttributes(dir.FullName) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == FileAttributes.Directory);
    }

    // Only the pinned runtime and the six application files are packed.
    // Refuse ambiguous paths and special names even on a damaged distribution.
    private static void CheckName(string name)
    {
        Require(name.Length <= 140 && !String.Equals(name, Receipt, StringComparison.OrdinalIgnoreCase));
        var parts = name.Split('/');
        Require(parts.Length <= 4);
        foreach (var part in parts)
            Require(Regex.IsMatch(part, @"\A[A-Za-z0-9_][A-Za-z0-9._-]*\z") && !part.EndsWith(".") &&
                !Regex.IsMatch(part, @"\A(CON|AUX|PRN|NUL|COM[0-9]|LPT[0-9])(\.|\z)",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant));
    }

    // Atomically reserve a new sibling. Never extract into an existing tree.
    [DllImport("kernel32.dll", EntryPoint = "CreateDirectoryW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool CreateDirectory(string path, IntPtr security);

    private static string PathFor(string root, string name)
    {
        return Path.Combine(root, name.Replace('/', '\\'));
    }

    private static HashSet<string> Folders(IEnumerable<string> names)
    {
        var result = new HashSet<string>(StringComparer.Ordinal);
        foreach (var name in names)
            for (int i = name.IndexOf('/'); i >= 0; i = name.IndexOf('/', i + 1))
                result.Add(name.Substring(0, i));
        return result;
    }

    private static void Inventory(string root, string folder, HashSet<string> paths, HashSet<string> dirs)
    {
        CheckDirectory(root);
        foreach (var item in Directory.EnumerateFileSystemEntries(root))
        {
            var name = folder + Path.GetFileName(item);
            var flags = File.GetAttributes(item);
            Require((flags & FileAttributes.ReparsePoint) == 0);
            if ((flags & FileAttributes.Directory) == 0) Require(paths.Remove(name));
            else
            {
                Require(dirs.Remove(name));
                Inventory(item, name + "/", paths, dirs);
            }
        }
    }

    private static string Fingerprint(IDictionary<string, string> files)
    {
        var lines = files.OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => pair.Value + "  " + pair.Key + "\n");
        using (var input = new MemoryStream(Encoding.ASCII.GetBytes(String.Concat(lines))))
            return Hash(input);
    }

    private static string Stamp(string package, string tree, string link)
    {
        return "OptiEVE Desktop 1\n" + package + "\n" + tree + "\n" + link + "\n";
    }

    // On Windows a graphics driver can create this empty pair in the app's
    // working directory on first launch. Never accept files from the driver.
    private const string DriverRoot = "NVIDIA Corporation";
    private const string DriverLogs = DriverRoot + "/umdlogs";

    // The stamp supplies no paths. The archive defines every program file.
    // Keep staging strict and require the same layout on both inspections.
    private static string[] Inspect(string directory, IEnumerable<string> names, bool driverFolders = false)
    {
        var files = new HashSet<string>(names, StringComparer.Ordinal);
        var dirs = Folders(names);
        if (driverFolders)
        {
            dirs.Add(DriverRoot);
            dirs.Add(DriverLogs);
        }
        files.Add(Receipt);
        Inventory(directory, "", files, dirs);
        Require(files.Count == 0 && dirs.Count == 0);
        if (driverFolders)
        {
            Require(File.GetAttributes(PathFor(directory, DriverRoot)) == FileAttributes.Directory);
            Require(File.GetAttributes(PathFor(directory, DriverLogs)) == FileAttributes.Directory);
        }
        var marker = new FileInfo(Path.Combine(directory, Receipt));
        Require(marker.Length <= 240);
        var fields = File.ReadAllText(marker.FullName).Split('\n');
        Require(fields.Length == 5 && fields[0] == "OptiEVE Desktop 1" && fields[4] == "" &&
            Regex.IsMatch(fields[1], @"\A[0-9a-f]{64}\z") && Regex.IsMatch(fields[3], @"\A(-|[0-9a-f]{64})\z"));
        using (File.Open(Path.Combine(directory, Executable), FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
        long bytes = 0;
        var observed = new Dictionary<string, string>();
        foreach (var name in names)
        {
            var path = PathFor(directory, name);
            bytes = checked(bytes + new FileInfo(path).Length);
            Require(bytes <= Limit);
            observed.Add(name, FileHash(path));
        }
        Require(fields[2] == Fingerprint(observed));
        return fields;
    }

    private static void ClearKnown(string directory, IDictionary<string, string> created, Action<string> deleteFile)
    {
        // No recursive removal. Keep partial or unexpected files for inspection.
        foreach (var file in created)
        {
            var path = PathFor(directory, file.Key);
            CheckDirectory(Path.GetDirectoryName(path));
            Require(FileHash(path) == file.Value);
            deleteFile(path);
        }
        foreach (var name in Folders(created.Keys).OrderByDescending(n => n.Length))
        {
            var path = PathFor(directory, name);
            CheckDirectory(path);
            Directory.Delete(path, false);
        }
        CheckDirectory(directory);
        Directory.Delete(directory, false);
    }

    private static void WriteStamp(string directory, IDictionary<string, string> files, string zip, string tree, string link)
    {
        var bytes = Encoding.ASCII.GetBytes(Stamp(zip, tree, link));
        using (var stream = File.Open(Path.Combine(directory, Receipt), FileMode.CreateNew, FileAccess.Write))
            stream.Write(bytes, 0, bytes.Length);
        using (var input = new MemoryStream(bytes)) files.Add(Receipt, Hash(input));
    }

    internal sealed class Result
    {
        internal string Backup;
        internal string RemainingFolder;
        internal bool LinkCreated;
        internal string RemainingShortcut;
        internal bool ShortcutRetained;
        internal bool Removed;
        internal bool Unchanged;
    }

    internal Result Apply(Stream package, string sha256, bool updating, bool remove, bool shortcut,
                          Action<int> progress)
    {
        return ApplyCore(package, sha256, updating, remove, shortcut, progress, File.Delete);
    }

    private Result ApplyCore(Stream package, string sha256, bool updating, bool remove, bool shortcut,
                             Action<int> progress, Action<string> deleteFile)
    {
        Require(!remove || updating);
        Require(package != null && Hash(package) == sha256);
        package.Position = 0;
        using (var archive = new ZipArchive(package, ZipArchiveMode.Read, true))
        {
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = 0;
            Require(archive.Entries.Count > 0 && archive.Entries.Count <= 512);
            foreach (var entry in archive.Entries)
            {
                CheckName(entry.FullName);
                Require(names.Add(entry.FullName) && entry.Length > 0);
                total = checked(total + entry.Length);
                Require(total <= Limit);
            }
            foreach (var name in new[] { Executable, "LICENSE", "LICENSES.chromium.html", "resources/app/main.mjs",
                     "resources/app/package.json", "resources/app/notices.txt", "resources/app/ui/index.html",
                     "resources/app/ui/renderer.js", "resources/app/ui/style.css" })
                Require(archive.GetEntry(name) != null);
            Require(!names.Contains("resources/default_app.asar") && !Folders(names).Overlaps(names));

            CheckDirectory(Path.GetDirectoryName(parent));
            Directory.CreateDirectory(parent);
            CheckDirectory(parent);
            Require(Directory.Exists(Destination) == updating && !File.Exists(Destination));
            if (updating) CheckDirectory(Destination);
            bool driverFolders = updating && Directory.Exists(PathFor(Destination, DriverRoot));
            var previous = updating ? Inspect(Destination, names, driverFolders) : null;
            bool sameBuild = previous != null && previous[1] == sha256;
            Require(!remove || sameBuild);
            bool extract = !sameBuild;
            var files = new Dictionary<string, string>();
            var stage = Path.Combine(parent, "OptiEVE.stage." + Guid.NewGuid().ToString("N"));
            var result = new Result();
            var staged = false;
            try
            {
                if (extract)
                {
                    Require(CreateDirectory(stage, IntPtr.Zero));
                    staged = true;
                    CheckDirectory(stage);
                    foreach (var dir in Folders(names).OrderBy(n => n.Length))
                    {
                        var path = PathFor(stage, dir);
                        CheckDirectory(Path.GetDirectoryName(path));
                        Require(CreateDirectory(path, IntPtr.Zero));
                    }
                }

                long done = 0;
                var buffer = new byte[128 * 1024];
                foreach (var entry in archive.Entries)
                {
                    string path = PathFor(stage, entry.FullName);
                    using (var source = entry.Open())
                    using (var hash = SHA256.Create())
                    using (var output = extract ? File.Open(path, FileMode.CreateNew, FileAccess.Write) : Stream.Null)
                    {
                        long length = 0;
                        int count;
                        while ((count = source.Read(buffer, 0, buffer.Length)) != 0)
                        {
                            length += count;
                            Require(length <= entry.Length);
                            output.Write(buffer, 0, count);
                            hash.TransformBlock(buffer, 0, count, buffer, 0);
                        }
                        Require(length == entry.Length);
                        hash.TransformFinalBlock(buffer, 0, 0);
                        files.Add(entry.FullName, BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant());
                        done += length;
                        progress((int)(done * 85 / total));
                    }
                }

                var tree = Fingerprint(files);
                if (sameBuild) Require(previous[2] == tree);
                if (remove)
                {
                    var stamp = Path.Combine(Destination, Receipt);
                    files.Add(Receipt, FileHash(stamp));
                    // A change during validation must stop removal before it begins.
                    Require(previous.SequenceEqual(Inspect(Destination, names, driverFolders)));
                    // Windows can rename a folder that contains read-only files
                    // and then refuse to delete those files. Check the entire
                    // set, including the receipt, before moving anything.
                    foreach (var name in files.Keys)
                    {
                        var path = PathFor(Destination, name);
                        Require((File.GetAttributes(path) &
                            (FileAttributes.ReadOnly | FileAttributes.ReparsePoint | FileAttributes.Directory)) == 0);
                        using (File.Open(path, FileMode.Open, FileAccess.Read, FileShare.None)) { }
                    }
                    Directory.Move(Destination, stage);
                    try
                    {
                        if (driverFolders)
                        {
                            // Never delete driver files. Stop before removing any
                            // program file if either folder gained content.
                            foreach (var name in new[] { DriverLogs, DriverRoot })
                            {
                                var path = PathFor(stage, name);
                                CheckDirectory(path);
                                Directory.Delete(path, false);
                            }
                        }
                        ClearKnown(stage, files, deleteFile);
                    }
                    catch (Exception)
                    {
                        // A file may already be gone. Never restore an incomplete
                        // program, retry deletion, or remove its shortcut here.
                        result.RemainingFolder = Path.GetFileName(stage);
                        result.ShortcutRetained = File.Exists(Shortcut);
                        return result;
                    }
                    if (previous[3] != "-" && File.Exists(Shortcut))
                    {
                        // The program was removed successfully. Report any
                        // busy or changed shortcut without claiming failure.
                        result.ShortcutRetained = true;
                        try
                        {
                            CheckDirectory(menu);
                            if (FileHash(Shortcut) == previous[3])
                            {
                                File.Delete(Shortcut);
                                result.ShortcutRetained = false;
                            }
                        }
                        catch (IOException) { }
                        catch (InvalidDataException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                    result.Removed = true;
                    return result;
                }

                string pendingLink = null;
                string linkHash = updating ? previous[3] : "-";
                if (shortcut && CanAddShortcut)
                {
                    CheckDirectory(menu);
                    pendingLink = stage + ".lnk";
                    StartMenu.Save(pendingLink, Destination);
                    linkHash = FileHash(pendingLink);
                }
                try
                {
                    if (sameBuild)
                    {
                        // Verify without extracting another copy of the runtime.
                        // Only the requested missing shortcut can need repair.
                        result.Unchanged = true;
                        if (pendingLink != null)
                        {
                            var marker = Path.Combine(Destination, Receipt);
                            var change = stage + ".receipt";
                            using (var writer = File.Open(change, FileMode.CreateNew, FileAccess.Write))
                            {
                                var bytes = Encoding.ASCII.GetBytes(Stamp(sha256, tree, linkHash));
                                writer.Write(bytes, 0, bytes.Length);
                            }
                            try
                            {
                                Require(previous.SequenceEqual(Inspect(Destination, names, driverFolders)));
                                File.Replace(change, marker, null);
                            }
                            finally { if (File.Exists(change)) File.Delete(change); }
                            result.LinkCreated = PublishShortcut(pendingLink);
                        }
                        return result;
                    }
                    WriteStamp(stage, files, sha256, tree, linkHash);
                    Require(Inspect(stage, names)[2] == tree);
                    progress(95);
                    if (updating)
                    {
                        Require(previous.SequenceEqual(Inspect(Destination, names, driverFolders)));
                        result.Backup = Path.Combine(parent, "OptiEVE.previous." + Guid.NewGuid().ToString("N").Substring(0, 10));
                        Directory.Move(Destination, result.Backup);
                    }
                    try
                    {
                        Directory.Move(stage, Destination);
                        staged = false;
                    }
                    catch
                    {
                        if (result.Backup != null && !Directory.Exists(Destination))
                            Directory.Move(result.Backup, Destination);
                        throw;
                    }
                    if (pendingLink != null) result.LinkCreated = PublishShortcut(pendingLink);
                    return result;
                }
                finally
                {
                    if (pendingLink != null && !result.LinkCreated)
                        result.RemainingShortcut = CleanStagedShortcut(pendingLink, linkHash);
                }
            }
            finally
            {
                if (staged)
                {
                    try { ClearKnown(stage, files, File.Delete); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
            }
        }
    }
}
