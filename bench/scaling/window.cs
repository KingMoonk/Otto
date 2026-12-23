// A small window with coloured buttons, for check.mjs. It writes down what was clicked and typed.
// Usage: window.exe <unaware|system|monitor> <log file> <width> <height>
using System;
using System.Drawing;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Windows.Forms.Integration;

static class ScalingWindow {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

  [STAThread]
  static void Main(string[] args) {
    int context = args[0] == "unaware" ? -1 : args[0] == "system" ? -2 : -4;
    if (!SetProcessDpiAwarenessContext(new IntPtr(context))) { Console.Error.WriteLine("scaling mode refused"); Environment.Exit(3); }
    Show(args);
  }

  // On its own: loading WPF picks a scaling mode, and that must not come before the line above.
  [MethodImpl(MethodImplOptions.NoInlining)]
  static void Show(string[] args) {
    string log = args[1];
    int w = int.Parse(args[2]), h = int.Parse(args[3]);
    var form = new Form { Text = "Scaling " + args[0], AutoScaleMode = AutoScaleMode.None, StartPosition = FormStartPosition.Manual,
      Location = new Point(37, 23), ClientSize = new Size(w, h), BackColor = Color.White };
    Action<string> note = line => File.AppendAllText(log, line + "\n");
    form.MouseDown += (s, e) => note("missed at " + e.X + "," + e.Y);
    // Small and right at the edges: a cut-off picture or a wrong scale misses at least one.
    var at = new[] {
      Tuple.Create("Red", Color.FromArgb(230, 0, 0), 4, 4),
      Tuple.Create("Green", Color.FromArgb(0, 150, 0), w - 44, 4),
      Tuple.Create("Blue", Color.FromArgb(0, 0, 230), 4, h - 28),
      Tuple.Create("Purple", Color.FromArgb(150, 0, 150), w - 44, h - 28),
      Tuple.Create("Orange", Color.FromArgb(255, 140, 0), w / 2 - 20, h / 2 - 12),
    };
    foreach (var b in at) {
      string name = b.Item1;
      var button = new Button { AccessibleName = name, BackColor = b.Item2, FlatStyle = FlatStyle.Flat, Location = new Point(b.Item3, b.Item4), Size = new Size(40, 24), TabStop = false };
      button.FlatAppearance.BorderSize = 0;
      button.FlatAppearance.MouseOverBackColor = button.FlatAppearance.MouseDownBackColor = b.Item2;
      button.Click += (s, e) => note("clicked " + name);
      form.Controls.Add(button);
    }
    var box = new TextBox { AccessibleName = "Note", Location = new Point(w / 4, h / 4), Width = 140 };
    box.TextChanged += (s, e) => note("text " + box.Text);
    form.Controls.Add(box);
    // One of these is always scrolled out of the panel.
    var panel = new Panel { AutoScroll = true, Location = new Point(w * 6 / 10, h / 5), Size = new Size(150, 90), BorderStyle = BorderStyle.FixedSingle };
    foreach (var b in new[] { Tuple.Create("First", 4), Tuple.Create("Last", 700) }) {
      string name = b.Item1;
      var button = new Button { Text = name, Location = new Point(10, b.Item2), Size = new Size(70, 24), TabStop = false };
      button.Click += (s, e) => note("clicked " + name);
      panel.Controls.Add(button);
    }
    form.Controls.Add(panel);
    // Newer toolkits describe their controls themselves instead of leaving it to Windows.
    var modern = new System.Windows.Controls.Button { Content = "Modern" };
    modern.Click += (s, e) => note("clicked Modern");
    form.Controls.Add(new ElementHost { Location = new Point(w / 5, h * 7 / 10), Size = new Size(90, 30), Child = modern });
    form.Shown += (s, e) => note("ready");
    Application.Run(form);
  }
}
