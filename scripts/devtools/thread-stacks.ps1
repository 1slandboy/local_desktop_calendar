# Where every thread of a process is right now: each thread is paused for an instant, its stack is walked and it is
# resumed. Nothing is changed or written. Names come from DLL exports and from a .pdb next to the exe (if any);
# every frame also carries module+offset.
#   powershell -File scripts/devtools/thread-stacks.ps1 -ProcId <pid> [-SymbolPath <folder with the exe and its .pdb>]
param([Parameter(Mandatory)][int]$ProcId, [string]$SymbolPath = '', [int]$MaxFrames = 40)
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Diagnostics;
public class Stacks {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, int id);
  [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint a, bool i, int id);
  [DllImport("kernel32.dll")] static extern int SuspendThread(IntPtr h);
  [DllImport("kernel32.dll")] static extern int ResumeThread(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetThreadContext(IntPtr h, IntPtr ctx);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("dbghelp.dll", CharSet = CharSet.Ansi)] static extern bool SymInitialize(IntPtr p, string path, bool invade);
  [DllImport("dbghelp.dll")] static extern uint SymSetOptions(uint o);
  [DllImport("dbghelp.dll")] static extern bool StackWalk64(uint machine, IntPtr p, IntPtr t, IntPtr frame, IntPtr ctx, IntPtr read, IntPtr table, IntPtr modbase, IntPtr translate);
  [DllImport("dbghelp.dll")] static extern bool SymFromAddr(IntPtr p, ulong addr, out ulong disp, IntPtr info);
  [DllImport("kernel32.dll")] static extern IntPtr GetProcAddress(IntPtr m, string n);
  [DllImport("kernel32.dll")] static extern IntPtr LoadLibrary(string n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EP e, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);

  public static string Dump(int pid, string symbols, int max) {
    var sb = new StringBuilder();
    Process proc = Process.GetProcessById(pid);
    IntPtr hp = OpenProcess(0x001F0FFF, false, pid);
    SymSetOptions(0x00000002 | 0x00000004); // undecorate, deferred loads
    SymInitialize(hp, string.IsNullOrEmpty(symbols) ? null : symbols, true);
    IntPtr dbg = LoadLibrary("dbghelp.dll");
    IntPtr table = GetProcAddress(dbg, "SymFunctionTableAccess64"), modbase = GetProcAddress(dbg, "SymGetModuleBase64");
    var owners = new Dictionary<uint, List<string>>();
    EnumWindows((h, l) => { uint p; uint t = GetWindowThreadProcessId(h, out p); if (p == pid) { var c = new StringBuilder(64); GetClassName(h, c, 64); if (!owners.ContainsKey(t)) owners[t] = new List<string>(); if (!owners[t].Contains(c.ToString())) owners[t].Add(c.ToString()); } return true; }, IntPtr.Zero);
    var modules = new List<ProcessModule>(); foreach (ProcessModule m in proc.Modules) modules.Add(m);
    foreach (ProcessThread pt in proc.Threads) {
      IntPtr ht = OpenThread(0x001F03FF, false, pt.Id); if (ht == IntPtr.Zero) continue;
      IntPtr raw = Marshal.AllocHGlobal(1232 + 16); IntPtr ctx = new IntPtr((raw.ToInt64() + 15) & ~15L);
      for (int i = 0; i < 1232; i++) Marshal.WriteByte(ctx, i, 0);
      Marshal.WriteInt32(ctx, 0x30, 0x10000B);
      IntPtr frame = Marshal.AllocHGlobal(1024); for (int i = 0; i < 1024; i++) Marshal.WriteByte(frame, i, 0);
      IntPtr info = Marshal.AllocHGlobal(88 + 1024);
      SuspendThread(ht);
      var lines = new List<string>();
      if (GetThreadContext(ht, ctx)) {
        Marshal.WriteInt64(frame, 0, Marshal.ReadInt64(ctx, 0xF8)); Marshal.WriteInt32(frame, 12, 3);
        Marshal.WriteInt64(frame, 32, Marshal.ReadInt64(ctx, 0xA0)); Marshal.WriteInt32(frame, 44, 3);
        Marshal.WriteInt64(frame, 48, Marshal.ReadInt64(ctx, 0x98)); Marshal.WriteInt32(frame, 60, 3);
        for (int n = 0; n < max; n++) {
          if (!StackWalk64(0x8664, hp, ht, frame, ctx, IntPtr.Zero, table, modbase, IntPtr.Zero)) break;
          ulong pc = (ulong)Marshal.ReadInt64(frame, 0); if (pc == 0) break;
          string mod = "?"; ulong off = pc;
          foreach (var m in modules) { ulong b = (ulong)m.BaseAddress.ToInt64(); if (pc >= b && pc < b + (ulong)m.ModuleMemorySize) { mod = m.ModuleName; off = pc - b; break; } }
          for (int i = 0; i < 88 + 1024; i++) Marshal.WriteByte(info, i, 0);
          Marshal.WriteInt32(info, 0, 88); Marshal.WriteInt32(info, 80, 1023);
          ulong disp; string name = "";
          if (SymFromAddr(hp, pc, out disp, info)) name = "!" + Marshal.PtrToStringAnsi(new IntPtr(info.ToInt64() + 84)) + "+0x" + disp.ToString("x");
          lines.Add(mod + name + "  [+0x" + off.ToString("x") + "]");
        }
      }
      ResumeThread(ht); CloseHandle(ht); Marshal.FreeHGlobal(raw); Marshal.FreeHGlobal(frame); Marshal.FreeHGlobal(info);
      string tag = owners.ContainsKey((uint)pt.Id) ? "  owns windows: " + string.Join(", ", owners[(uint)pt.Id]) : "";
      sb.AppendLine("--- thread " + pt.Id + tag); foreach (var l in lines) sb.AppendLine("    " + l);
    }
    CloseHandle(hp); return sb.ToString();
  }
}
'@
[Stacks]::Dump($ProcId, $SymbolPath, $MaxFrames)
