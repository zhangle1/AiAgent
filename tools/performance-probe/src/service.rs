use std::{ffi::OsString, sync::mpsc, time::Duration};
use windows_service::{
    define_windows_service,
    service::*,
    service_control_handler::{self, ServiceControlHandlerResult},
    service_dispatcher,
};
const NAME: &str = "GuanmaiAgent";
define_windows_service!(entry, run);

pub fn start() -> windows_service::Result<()> {
    service_dispatcher::start(NAME, entry)
}
fn run(_: Vec<OsString>) {
    let (tx, rx) = mpsc::channel();
    let Ok(handler) = service_control_handler::register(NAME, move |event| match event {
        ServiceControl::Stop => {
            let _ = tx.send(());
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    }) else {
        return;
    };
    let mut status = ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: ServiceState::Running,
        controls_accepted: ServiceControlAccept::STOP,
        exit_code: ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::ZERO,
        process_id: None,
    };
    if handler.set_service_status(status.clone()).is_err() {
        return;
    }
    if super::sample(rx, false).is_err() {
        status.exit_code = ServiceExitCode::ServiceSpecific(1);
    }
    status.current_state = ServiceState::Stopped;
    status.controls_accepted = ServiceControlAccept::empty();
    let _ = handler.set_service_status(status);
}
