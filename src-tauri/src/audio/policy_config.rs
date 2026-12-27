#![allow(non_snake_case)]

use std::ffi::c_void;
use windows::core::{interface, GUID, HRESULT, IUnknown, IUnknown_Vtbl, Interface, PCWSTR};
use windows::Win32::Foundation::BOOL;
use windows::Win32::Media::Audio::ERole;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};

/// CLSID for PolicyConfigClient (Windows 7 and later)
pub const CLSID_POLICY_CONFIG_CLIENT: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

/// CLSID for PolicyConfigVista (Windows Vista fallback)
pub const CLSID_POLICY_CONFIG_VISTA: GUID = GUID::from_u128(0x294935ce_f637_4e7c_a41b_ab255460b862);

/// Modern Windows 7, 8, 10, and 11 PolicyConfig interface.
/// In Windows 7+, `ResetDeviceFormat` was introduced at slot 5 (index after IUnknown methods),
/// placing `SetDefaultEndpoint` at slot 13 (vtable index 13).
#[interface("f8679f50-850a-41cf-9c72-430f290290c8")]
pub(crate) unsafe trait IPolicyConfig: IUnknown {
    fn GetMixFormat(&self, psz_device_name: PCWSTR, pp_format: *mut c_void) -> HRESULT;
    fn GetDeviceFormat(&self, psz_device_name: PCWSTR, b_default: BOOL, pp_format: *mut c_void) -> HRESULT;
    fn ResetDeviceFormat(&self, psz_device_name: PCWSTR) -> HRESULT;
    fn SetDeviceFormat(&self, psz_device_name: PCWSTR, p_endpoint_format: *mut c_void, p_mix_format: *mut c_void) -> HRESULT;
    fn GetProcessingPeriod(&self, psz_device_name: PCWSTR, b_default: BOOL, pmft_default_period: *mut c_void, pmft_minimum_period: *mut c_void) -> HRESULT;
    fn SetProcessingPeriod(&self, psz_device_name: PCWSTR, pmft_period: *mut c_void) -> HRESULT;
    fn GetShareMode(&self, psz_device_name: PCWSTR, p_mode: *mut c_void) -> HRESULT;
    fn SetShareMode(&self, psz_device_name: PCWSTR, mode: *mut c_void) -> HRESULT;
    fn GetPropertyValue(&self, psz_device_name: PCWSTR, b_fx_store: BOOL, key: *const c_void, pv: *mut c_void) -> HRESULT;
    fn SetPropertyValue(&self, psz_device_name: PCWSTR, b_fx_store: BOOL, key: *const c_void, pv: *mut c_void) -> HRESULT;
    fn SetDefaultEndpoint(&self, psz_device_name: PCWSTR, role: ERole) -> HRESULT;
    fn SetEndpointVisibility(&self, psz_device_name: PCWSTR, b_visible: BOOL) -> HRESULT;
}

/// Legacy Windows Vista PolicyConfig interface without `ResetDeviceFormat`.
/// In Vista, `SetDefaultEndpoint` was at slot 12.
#[interface("568b9108-44bf-40b4-9006-86afe5b5a620")]
pub(crate) unsafe trait IPolicyConfigVista: IUnknown {
    fn GetMixFormat(&self, psz_device_name: PCWSTR, pp_format: *mut c_void) -> HRESULT;
    fn GetDeviceFormat(&self, psz_device_name: PCWSTR, b_default: BOOL, pp_format: *mut c_void) -> HRESULT;
    fn SetDeviceFormat(&self, psz_device_name: PCWSTR, p_endpoint_format: *mut c_void, p_mix_format: *mut c_void) -> HRESULT;
    fn GetProcessingPeriod(&self, psz_device_name: PCWSTR, b_default: BOOL, pmft_default_period: *mut c_void, pmft_minimum_period: *mut c_void) -> HRESULT;
    fn SetProcessingPeriod(&self, psz_device_name: PCWSTR, pmft_period: *mut c_void) -> HRESULT;
    fn GetShareMode(&self, psz_device_name: PCWSTR, p_mode: *mut c_void) -> HRESULT;
    fn SetShareMode(&self, psz_device_name: PCWSTR, mode: *mut c_void) -> HRESULT;
    fn GetPropertyValue(&self, psz_device_name: PCWSTR, b_fx_store: BOOL, key: *const c_void, pv: *mut c_void) -> HRESULT;
    fn SetPropertyValue(&self, psz_device_name: PCWSTR, b_fx_store: BOOL, key: *const c_void, pv: *mut c_void) -> HRESULT;
    fn SetDefaultEndpoint(&self, psz_device_name: PCWSTR, role: ERole) -> HRESULT;
    fn SetEndpointVisibility(&self, psz_device_name: PCWSTR, b_visible: BOOL) -> HRESULT;
}

/// Sets the default audio endpoint for the specified role in a fully typed manner.
/// Eliminates raw memory transmutes and brittle vtable indexing.
pub fn set_default_endpoint_native(device_id: PCWSTR, role: ERole) -> windows::core::Result<()> {
    // 1. Try modern PolicyConfigClient first, then fallback to Vista PolicyConfig COM class
    let unknown: IUnknown = unsafe {
        CoCreateInstance(&CLSID_POLICY_CONFIG_CLIENT, None, CLSCTX_ALL)
            .or_else(|_| CoCreateInstance(&CLSID_POLICY_CONFIG_VISTA, None, CLSCTX_ALL))
    }.map_err(|e| {
        windows::core::Error::new(
            e.code(),
            format!("Failed to create PolicyConfig COM instance (CLSID_POLICY_CONFIG_CLIENT / CLSID_POLICY_CONFIG_VISTA): {e}"),
        )
    })?;

    // 2. Query interface: IPolicyConfig (Win7+) first, then fallback to IPolicyConfigVista
    if let Ok(policy) = unknown.cast::<IPolicyConfig>() {
        let hr = unsafe { policy.SetDefaultEndpoint(device_id, role) };
        if hr.is_err() {
            return Err(windows::core::Error::new(
                hr,
                format!("IPolicyConfig::SetDefaultEndpoint failed with HRESULT 0x{:08X}", hr.0),
            ));
        }
        Ok(())
    } else if let Ok(policy_vista) = unknown.cast::<IPolicyConfigVista>() {
        let hr = unsafe { policy_vista.SetDefaultEndpoint(device_id, role) };
        if hr.is_err() {
            return Err(windows::core::Error::new(
                hr,
                format!("IPolicyConfigVista::SetDefaultEndpoint failed with HRESULT 0x{:08X}", hr.0),
            ));
        }
        Ok(())
    } else {
        Err(windows::core::Error::new(
            windows::core::HRESULT(-2147467262), // E_NOINTERFACE
            "Neither IPolicyConfig nor IPolicyConfigVista is supported on this system",
        ))
    }
}
