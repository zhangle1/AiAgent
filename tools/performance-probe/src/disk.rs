use std::ptr::{null, null_mut};
use windows_sys::Win32::System::Performance::*;

pub struct Disk(PDH_HQUERY, PDH_HCOUNTER);

impl Disk {
    pub fn open() -> Option<Self> {
        let mut query = null_mut();
        let mut counter = null_mut();
        let path: Vec<u16> = r"\PhysicalDisk(_Total)\Avg. Disk sec/Transfer"
            .encode_utf16()
            .chain([0])
            .collect();
        // The query owns the counter. Both stay on the sampling thread until drop.
        unsafe {
            if PdhOpenQueryW(null(), 0, &mut query) != 0 {
                return None;
            }
            if PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) != 0 {
                PdhCloseQuery(query);
                return None;
            }
            PdhCollectQueryData(query);
        }
        Some(Self(query, counter))
    }
    pub fn latency(&self) -> Option<f64> {
        let mut value = PDH_FMT_COUNTERVALUE::default();
        // Read the double union member only after a successful formatted read.
        unsafe {
            if PdhCollectQueryData(self.0) != 0
                || PdhGetFormattedCounterValue(self.1, PDH_FMT_DOUBLE, null_mut(), &mut value) != 0
                || value.CStatus > 1
            {
                return None;
            }
            Some(value.Anonymous.doubleValue * 1000.0)
        }
    }
}
impl Drop for Disk {
    fn drop(&mut self) {
        unsafe {
            PdhCloseQuery(self.0);
        }
    }
}
