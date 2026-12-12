# Test backdrop for the step 2 spike: a borderless window with a sharp, high-contrast pattern.
# The widget is placed over it, so screen captures of the widget contain only this pattern and the
# widget itself (never the user's real desktop), and blur is easy to measure.
param()
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[Dpi]::SetProcessDPIAware() | Out-Null

$form = New-Object System.Windows.Forms.Form
$form.Text = 'SPIKE-BACKDROP'
$form.FormBorderStyle = 'None'
# Cover the whole primary screen so no real desktop content is ever visible behind the widget.
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point($b.X, $b.Y)
$form.Size = New-Object System.Drawing.Size($b.Width, $b.Height)
$form.ShowInTaskbar = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(24, 26, 60)

$form.Add_Paint({
  param($s, $e)
  $g = $e.Graphics
  $w = $s.ClientSize.Width; $h = $s.ClientSize.Height
  # Big saturated blocks (checker, 600 x 400): real blur makes the colour under the widget vary smoothly with
  # position, while a flat fallback colour does not. The 1 px grid below gives a sharp detail to measure.
  $colors = @('#ff2d95', '#00e5ff', '#ffe600', '#7c4dff')
  for ($by = 0; $by -lt $h; $by += 400) {
    for ($bx = 0; $bx -lt $w; $bx += 600) {
      $c = [System.Drawing.ColorTranslator]::FromHtml($colors[(([math]::Floor($bx / 600)) + 2 * ([math]::Floor($by / 400))) % 4])
      $brush = New-Object System.Drawing.SolidBrush($c)
      $g.FillRectangle($brush, $bx, $by, 600, 400)
      $brush.Dispose()
    }
  }
  # 1 px white grid every 40 px.
  $grid = New-Object System.Drawing.Pen([System.Drawing.Color]::White, 1)
  for ($x = 0; $x -lt $w; $x += 40) { $g.DrawLine($grid, $x, 0, $x, $h) }
  for ($y = 0; $y -lt $h; $y += 40) { $g.DrawLine($grid, 0, $y, $w, $y) }
  $grid.Dispose()
  $font = New-Object System.Drawing.Font('Segoe UI', 72, [System.Drawing.FontStyle]::Bold)
  $g.DrawString('BACKDROP', $font, [System.Drawing.Brushes]::White, 40, 20)
  $font.Dispose()
})
[System.Windows.Forms.Application]::Run($form)
