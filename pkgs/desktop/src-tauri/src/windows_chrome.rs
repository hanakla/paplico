use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Dwm::DwmExtendFrameIntoClientArea;
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetricsForDpi, IsZoomed, SetWindowPos, NCCALCSIZE_PARAMS, SM_CXPADDEDBORDER,
    SM_CYFRAME, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    WM_NCCALCSIZE, WM_NCDESTROY,
};

const SUBCLASS_ID: usize = 0x5041_5043; // "PAPC"

/// Extends the client area over the native Windows title bar while keeping
/// the DWM frame (drop shadow, Windows 11 rounded corners, edge resize, Aero Snap).
/// Must be called on the UI thread that owns `window`.
pub fn install(window: &tauri::WebviewWindow) {
    let Ok(handle) = window.window_handle() else {
        return;
    };
    let RawWindowHandle::Win32(win32) = handle.as_raw() else {
        return;
    };
    let hwnd = HWND(win32.hwnd.get() as *mut core::ffi::c_void);

    unsafe {
        // A 1px top DWM margin preserves the native window shadow and rounded corners.
        let margins = MARGINS {
            cxLeftWidth: 0,
            cxRightWidth: 0,
            cyTopHeight: 1,
            cyBottomHeight: 0,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

        if SetWindowSubclass(hwnd, Some(frame_subclass_proc), SUBCLASS_ID, 0).as_bool() {
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }
}

unsafe extern "system" fn frame_subclass_proc(
    hwnd: HWND,
    u_msg: u32,
    w_param: WPARAM,
    l_param: LPARAM,
    u_id_subclass: usize,
    _dw_ref_data: usize,
) -> LRESULT {
    match u_msg {
        WM_NCCALCSIZE if w_param.0 != 0 => {
            let params = &mut *(l_param.0 as *mut NCCALCSIZE_PARAMS);
            let orig_top = params.rgrc[0].top;

            // Let Windows compute the standard non-client borders on left/right/bottom
            // (and maximized work-area insets), then reclaim only the title bar height.
            let res = DefSubclassProc(hwnd, u_msg, w_param, l_param);

            if IsZoomed(hwnd).as_bool() {
                let dpi = match GetDpiForWindow(hwnd) {
                    0 => 96,
                    dpi => dpi,
                };
                let frame_y = GetSystemMetricsForDpi(SM_CYFRAME, dpi)
                    + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
                params.rgrc[0].top = orig_top + frame_y;
            } else {
                params.rgrc[0].top = orig_top;
            }

            res
        }
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(frame_subclass_proc), u_id_subclass);
            DefSubclassProc(hwnd, u_msg, w_param, l_param)
        }
        _ => DefSubclassProc(hwnd, u_msg, w_param, l_param),
    }
}
