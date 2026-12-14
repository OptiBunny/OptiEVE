using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("OptiEVE Desktop Setup")]
[assembly: AssemblyProduct("OptiEVE Desktop")]
[assembly: AssemblyVersion("0.1.0.0")]

internal static class StartMenu
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLink
    {
        void GetPath(IntPtr file, int maximum, IntPtr data, int flags);
        void GetIDList(out IntPtr id);
        void SetIDList(IntPtr id);
        void GetDescription(IntPtr description, int maximum);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
        void GetWorkingDirectory(IntPtr directory, int maximum);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string directory);
        void GetArguments(IntPtr arguments, int maximum);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int command);
        void SetShowCmd(int command);
        void GetIconLocation(IntPtr file, int maximum, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string file, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string file, int reserved);
        void Resolve(IntPtr window, int flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
    }

    internal static void Save(string path, string destination)
    {
        var link = (IShellLink)new ShellLink();
        try
        {
            link.SetPath(Path.Combine(destination, Install.Executable));
            link.SetWorkingDirectory(destination);
            link.SetDescription(Install.Name);
            ((IPersistFile)link).Save(path, true);
        }
        finally { Marshal.ReleaseComObject(link); }
    }
}

internal sealed class Setup : Form
{
    private readonly Install engine;
    private readonly bool existing;
    private readonly Label heading = new Label(), detail = new Label(), status = new Label();
    private readonly CheckBox menu = new CheckBox();
    private readonly Button primary = new Button(), cancel = new Button(), remove = new Button();
    private readonly ProgressBar bar = new ProgressBar();
    private bool busy;
    private bool installed;

    [STAThread]
    private static int Main(string[] args)
    {
        // No unattended mode, profile path, destination or network input.
        if (args.Length != 0) return 2;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            var engine = new Install(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs));
            using (var form = new Setup(engine)) Application.Run(form);
            return 0;
        }
        catch
        {
            MessageBox.Show("Setup could not open your Windows program folders. No sign-in is required.",
                Install.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    internal Setup(Install target)
    {
        engine = target;
        existing = Directory.Exists(target.Destination);
        Text = "OptiEVE Desktop Setup";
        Font = new Font("Segoe UI", 10F);
        AutoScaleMode = AutoScaleMode.Font;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScroll = true;
        MinimizeBox = true;
        ShowIcon = false;
        BackColor = SystemColors.Window;
        ForeColor = SystemColors.WindowText;

        var content = new TableLayoutPanel {
            Dock = DockStyle.Fill, AutoScroll = true, ColumnCount = 1, RowCount = 8, Padding = new Padding(26, 22, 26, 18)
        };
        content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        var brand = new Label { Text = "OptiEVE    /    WINDOWS  x64", Font = new Font(Font, FontStyle.Bold),
            ForeColor = SystemInformation.HighContrast ? SystemColors.WindowText : Color.FromArgb(0, 100, 133) };
        heading.Font = new Font("Segoe UI", 18F, FontStyle.Bold);
        heading.Text = existing ? "Manage OptiEVE Desktop" : "Install OptiEVE Desktop";
        detail.Text = existing
            ? "Close OptiEVE first. Setup checks the installed files and keeps the previous build when updating."
            : "Install for this Windows account. Open the dashboard offline to try the manufacturing demo or connect a character later.";
        menu.Text = "Add a shortcut to the &Start menu";
        menu.AutoSize = true;
        menu.Enabled = target.CanAddShortcut;
        menu.Checked = menu.Enabled;
        if (!menu.Enabled) menu.Text = File.Exists(target.Shortcut) ?
            "An existing Start menu shortcut will stay in place." : Directory.Exists(target.Shortcut) ?
            "A folder already uses the shortcut name." : "The Start menu is unavailable.";
        bar.Dock = DockStyle.Top;
        bar.Height = 8;
        bar.AccessibleName = "Setup progress";
        status.Text = "%LOCALAPPDATA%\\Programs\\OptiEVE Desktop\r\nConnections and wallet history stay in your Windows profile.";
        foreach (var label in new[] {brand, heading, detail, status})
        {
            label.Dock = DockStyle.Top;
            label.AutoSize = true;
            label.UseMnemonic = false;
            label.Margin = new Padding(0, 0, 0, 12);
        }
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true,
            WrapContents = true, FlowDirection = FlowDirection.RightToLeft, Margin = Padding.Empty };
        foreach (var button in new[] {primary, cancel, remove})
        {
            button.AutoSize = true;
            button.Padding = new Padding(12, 4, 12, 4);
            button.UseVisualStyleBackColor = true;
            buttons.Controls.Add(button);
        }
        primary.Text = existing ? "&Update" : "&Install";
        remove.Text = "&Remove app";
        remove.Visible = existing;
        cancel.Text = "Cancel";
        cancel.Click += delegate { Close(); };
        remove.Click += delegate {
            if (MessageBox.Show(this, "Remove this version of OptiEVE Desktop? Your profile, saved history and any previous versions will stay on this PC.",
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
                Start(true);
        };
        primary.Click += delegate {
            if (!installed) { Start(false); return; }
            try
            {
                Install.CheckDirectory(engine.Destination);
                Process.Start(new ProcessStartInfo(Path.Combine(engine.Destination, Install.Executable)) {
                    UseShellExecute = false, WorkingDirectory = engine.Destination
                });
                Close();
            }
            catch { status.Text = "Could not open OptiEVE. Close Setup and try opening it from the program folder."; }
        };
        FormClosing += (sender, e) => { if (busy && e.CloseReason == CloseReason.UserClosing) e.Cancel = true; };
        // Keep the text at its preferred wrapped height. Only the gap above
        // the buttons may shrink when space is tight or the font is large.
        var rows = new Control[] {brand, heading, detail, menu, bar, status};
        for (int i = 0; i < rows.Length; i++)
        {
            content.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            content.Controls.Add(rows[i], 0, i);
        }
        content.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
        content.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        content.Controls.Add(buttons, 0, 7);
        menu.Margin = new Padding(0, 0, 0, 17);
        bar.Margin = new Padding(0, 0, 0, 16);
        Controls.Add(content);
        ClientSize = new Size(570, 410);
        MinimumSize = new Size(450, 395);
        AcceptButton = primary;
        CancelButton = cancel;
    }

    private void Start(bool removing)
    {
        if (busy) return;
        busy = true;
        bool shortcut = menu.Checked;
        primary.Enabled = cancel.Enabled = remove.Enabled = menu.Enabled = false;
        status.Text = removing ? "Checking the installed files before removal…" : "Verifying the package and preparing your app…";
        var worker = new Thread(() => {
            Install.Result result = null;
            try
            {
                using (var zip = Install.Embedded())
                    result = engine.Apply(zip, Payload.Hash, existing, removing, shortcut, value =>
                        BeginInvoke(new Action(() => { bar.Value = value; })));
            }
            catch (Exception) { /* Display only recovery instructions. */ }
            BeginInvoke(new Action(() => Finish(result, removing, shortcut)));
        });
        worker.SetApartmentState(ApartmentState.STA);
        worker.Start();
    }

    private void Finish(Install.Result result, bool removing, bool shortcut)
    {
        busy = false;
        cancel.Text = "Close";
        cancel.Enabled = true;
        menu.Visible = remove.Visible = false;
        if (result == null)
        {
            heading.Text = "Setup could not finish";
            detail.Text = "Close OptiEVE, check free space and verify the download. Setup stops if it encounters unfamiliar files or linked folders.";
            status.Text = removing ? "Use the matching installer. Check for busy or read-only files in the program folder before retrying." :
                "Check the Programs folder for a saved previous version before trying again. You can also use the portable ZIP.";
            bar.Value = 0;
        }
        else if (result.RemainingFolder != null)
        {
            installed = false;
            bar.Value = 0;
            heading.Text = "Removal incomplete";
            detail.Text = "Setup moved the app. Do not run the remaining files. Your connections and history are unchanged.";
            status.Text = "Review this folder in %LOCALAPPDATA%\\Programs\r\n" + result.RemainingFolder +
                (result.ShortcutRetained ? "\r\nThe Start menu shortcut remains. Do not use it." : "\r\nNo Start menu shortcut was found.");
        }
        else
        {
            bar.Value = 100;
            installed = !result.Removed;
            heading.Text = result.Unchanged ? "This build is installed" : installed ? "OptiEVE is ready" : "Application removed";
            detail.Text = installed ? "Open OptiEVE now or start it later from your program folder. Keep this Setup to remove the app." :
                "Your connections and wallet history remain in your Windows profile. Removing the app does not revoke EVE permissions.";
            status.Text = installed ? "%LOCALAPPDATA%\\Programs\\OptiEVE Desktop" : "You can close Setup now.";
            if (result.Backup != null) status.Text += "\r\nSetup saved the previous build in " + Path.GetFileName(result.Backup) + ".";
            if (result.ShortcutRetained) status.Text = "Setup left a busy or modified shortcut in the Start menu.";
            if (installed && shortcut && !result.LinkCreated) status.Text += "\r\nSetup could not add a new Start menu shortcut.";
            if (result.RemainingShortcut != null)
                status.Text += "\r\nUnused shortcut left in %LOCALAPPDATA%\\Programs\r\n" + result.RemainingShortcut;
        }
        primary.Text = "&Open OptiEVE";
        primary.Visible = primary.Enabled = installed;
        AcceptButton = installed ? primary : cancel;
        (installed ? primary : cancel).Focus();
    }
}
