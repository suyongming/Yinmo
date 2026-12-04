# Yinmo: Windows native path picker.
# Directory = Explorer-style folder dialog (same family as OpenFileDialog: address bar + search).
# File = OpenFileDialog.
# stdout: selected path as UTF-8 Base64.
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('directory', 'file')]
  [string]$Kind,

  [string]$Start = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms | Out-Null

if (-not ('Yinmo.NativeFolderPicker' -as [type])) {
  Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace Yinmo {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  internal class FileOpenDialogRCW {}

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IntPtr pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
    void AddPlace(IShellItem psi, int alignment);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr pFilter);
    void GetResults(out IntPtr ppenum);
    void GetSelectedItems(out IntPtr ppsai);
  }

  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }

  public static class NativeFolderPicker {
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint SIGDN_FILESYSPATH = 0x80058000;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(
      [MarshalAs(UnmanagedType.LPWStr)] string pszPath,
      IntPtr pbc,
      [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
      out IShellItem ppv);

    public static string Pick(IntPtr owner, string title, string initialDir) {
      IFileOpenDialog dialog = (IFileOpenDialog)new FileOpenDialogRCW();
      try {
        dialog.SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
        if (!string.IsNullOrWhiteSpace(title)) dialog.SetTitle(title);
        dialog.SetOkButtonLabel("选择文件夹");
        if (!string.IsNullOrWhiteSpace(initialDir) && System.IO.Directory.Exists(initialDir)) {
          IShellItem folder;
          SHCreateItemFromParsingName(initialDir, IntPtr.Zero, typeof(IShellItem).GUID, out folder);
          if (folder != null) {
            dialog.SetFolder(folder);
            Marshal.ReleaseComObject(folder);
          }
        }
        int hr = dialog.Show(owner);
        if (hr != 0) return null;
        IShellItem result;
        dialog.GetResult(out result);
        string path;
        result.GetDisplayName(SIGDN_FILESYSPATH, out path);
        Marshal.ReleaseComObject(result);
        return path;
      } finally {
        Marshal.ReleaseComObject(dialog);
      }
    }
  }
}
'@
}

function Write-PathB64([string]$PathValue) {
  if ([string]::IsNullOrWhiteSpace($PathValue)) { return }
  $bytes = [Text.Encoding]::UTF8.GetBytes($PathValue)
  [Console]::Out.Write([Convert]::ToBase64String($bytes))
}

function New-OwnerForm {
  $owner = New-Object System.Windows.Forms.Form
  $owner.TopMost = $true
  $owner.ShowInTaskbar = $false
  $owner.WindowState = 'Minimized'
  $owner.Opacity = 0
  $null = $owner.Show()
  $owner.Activate()
  return $owner
}

function Show-FileDialog([string]$Title, [string]$StartPath, $Owner) {
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = $Title
  $dialog.Filter = 'Markdown/文本|*.md;*.txt;*.json|所有文件|*.*'
  $dialog.CheckFileExists = $true
  try {
    if ($StartPath -and (Test-Path -LiteralPath $StartPath -PathType Leaf)) {
      $dialog.InitialDirectory = [IO.Path]::GetDirectoryName($StartPath)
      $dialog.FileName = [IO.Path]::GetFileName($StartPath)
    } elseif ($StartPath -and (Test-Path -LiteralPath $StartPath -PathType Container)) {
      $dialog.InitialDirectory = $StartPath
    }
  } catch {}
  $result = $dialog.ShowDialog($Owner)
  if ($result -eq [Windows.Forms.DialogResult]::OK) { return [string]$dialog.FileName }
  return $null
}

$owner = New-OwnerForm
try {
  $startDir = [string]$Start
  if ($startDir) {
    try {
      if (Test-Path -LiteralPath $startDir -PathType Leaf) {
        $startDir = [IO.Path]::GetDirectoryName($startDir)
      }
    } catch {}
  }

  $chosen = $null
  if ($Kind -eq 'directory') {
    $title = '选择目录（用于配置，避免手打路径配错）'
    $hwnd = if ($owner) { $owner.Handle } else { [IntPtr]::Zero }
    # 与「选择文件」同族的资源管理器对话框（可搜索、可粘贴路径）
    $chosen = [Yinmo.NativeFolderPicker]::Pick($hwnd, $title, $startDir)
  } else {
    $chosen = Show-FileDialog -Title '选择文件（用于配置，避免手打路径配错）' -StartPath $Start -Owner $owner
  }

  if ($chosen) { Write-PathB64 $chosen }
} finally {
  try { $owner.Close() } catch {}
}
