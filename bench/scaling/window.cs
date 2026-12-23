// A small window with coloured buttons, for check.mjs. It writes down what was clicked and typed.
// Usage: window.exe <unaware|system|monitor> <log file> <width> <height>
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

static class ScalingWindow {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

  [STAThread]
  static void Main(string[] args) {
    int context = args[0] == "unaware" ? -1 : args[0] == "system" ? -2 : -4;
    if (!SetProcessDpiAwarenessContext(new IntPtr(context))) { Console.Error.WriteLine("scaling mode refused"); Environment.Exit(3); }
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
    form.Shown += (s, e) => note("ready");
    Application.Run(form);
  }
}
