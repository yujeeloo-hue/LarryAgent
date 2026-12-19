param([int]$RootPid)
$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::InvariantCulture
while ($true) {
  try {
    $at = [int64][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $procs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
    $keep = New-Object "System.Collections.Generic.HashSet[int]"
    [void]$keep.Add($RootPid)
    $changed = $true
    while ($changed) {
      $changed = $false
      foreach ($proc in $procs) {
        $procId = [int]$proc.ProcessId
        $parentId = [int]$proc.ParentProcessId
        if ($keep.Contains($parentId) -and -not $keep.Contains($procId)) {
          [void]$keep.Add($procId)
          $changed = $true
        }
      }
    }
    $rows = New-Object System.Collections.Generic.List[object]
    foreach ($proc in $procs) {
      $procId = [int]$proc.ProcessId
      if (-not $keep.Contains($procId)) { continue }
      $live = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if (-not $live) { continue }
      $cpu = 0.0
      if ($null -ne $live.CPU) { $cpu = [double]$live.CPU }
      $rows.Add([pscustomobject]@{
        pid = $procId
        ppid = [int]$proc.ParentProcessId
        name = [string]$proc.Name
        command = [string]$proc.CommandLine
        cpu = $cpu
        private = [int64]$live.PrivateMemorySize64
        workingSet = [int64]$live.WorkingSet64
      })
    }
    $payload = @{
      at = $at
      procs = $rows.ToArray()
    }
    [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
  } catch {
    [Console]::Out.WriteLine(("SAMPLER_ERROR " + $_.Exception.Message))
  }
  Start-Sleep -Milliseconds 350
}
