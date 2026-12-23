use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    env,
    fs::OpenOptions,
    io::Write,
    sync::mpsc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::{Networks, System};
#[cfg(windows)]
mod disk;
#[cfg(windows)]
mod service;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(windows)]
    if env::args().any(|s| s == "--service") {
        service::start()?;
        return Ok(());
    }
    let (_tx, rx) = mpsc::channel();
    sample(rx, env::args().any(|s| s == "--once"))
}
fn rate(bytes: u64, interval: f64) -> f64 {
    bytes as f64 * 8.0 / 1_000_000.0 / interval
}

fn enqueue(queue: &mut VecDeque<Value>, value: Value) {
    if queue.len() >= 720 {
        queue.pop_front();
    }
    queue.push_back(value);
}
fn sample(shutdown: mpsc::Receiver<()>, once: bool) -> Result<(), Box<dyn std::error::Error>> {
    let mut recording = env::var("GUANMAI_RECORD_FILE")
        .ok()
        .map(|path| OpenOptions::new().create(true).append(true).open(path))
        .transpose()?;
    let server = if recording.is_some() {
        String::from("http://127.0.0.1")
    } else {
        env::var("GUANMAI_SERVER")?
    };
    let endpoint = format!("{}/api/v1/performance-monitor/host", server.trim_end_matches('/'));
    let url: ureq::http::Uri = endpoint.parse()?;
    if !(url.scheme_str() == Some("https")
        || (url.scheme_str() == Some("http")
            && matches!(url.host(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    {
        return Err("Only HTTPS or local loopback HTTP is supported".into());
    }
    let key = env::var("GUANMAI_AGENT_KEY").unwrap_or_default();
    let host = env::var("GUANMAI_HOST_ID")?;
    if (key.is_empty() && recording.is_none())
        || host.is_empty()
        || host.len() > 64
        || host == "demo-host"
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    {
        return Err("Invalid host id or empty key".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(3)))
        .build()
        .into();
    let mut sys = System::new_all();
    let mut network = Networks::new_with_refreshed_list();
    #[cfg(windows)]
    let disk = disk::Disk::open();
    let mut previous = Instant::now();
    let mut queue = VecDeque::new();
    loop {
        let sleep = Duration::from_secs(5).saturating_sub(previous.elapsed());
        if !matches!(
            shutdown.recv_timeout(sleep),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            break;
        }
        sys.refresh_all();
        network.refresh(true);
        let elapsed = previous.elapsed().as_secs_f64();
        previous = Instant::now();
        if elapsed > 300.0 {
            continue;
        }
        let cores = sys.cpus().len().max(1) as f32;
        let mut processes: Vec<_> = sys
            .processes()
            .values()
            .filter(|p| p.pid().as_u32() != 0)
            .collect();
        processes.sort_unstable_by(|a, b| b.cpu_usage().total_cmp(&a.cpu_usage()));
        // Include memory-heavy processes even when idle.
        let mut top: Vec<_> = processes.iter().take(20).copied().collect();
        processes.sort_unstable_by_key(|p| std::cmp::Reverse(p.memory()));
        for p in processes.into_iter().take(10) {
            if !top.iter().any(|q| q.pid() == p.pid()) {
                top.push(p);
            }
        }
        let top:Vec<_>=top.into_iter().map(|p|{
            let io=p.disk_usage();
            json!({
                "name":p.name().to_string_lossy(),"pid":p.pid().as_u32(),"startedAt":p.start_time(),
                "cpu":p.cpu_usage()/cores,"memoryMb":p.memory() as f64/1048576.0,
                "readBytes":io.read_bytes,"writtenBytes":io.written_bytes
            })
        }).collect();
        let nics: Vec<_> = network
            .iter()
            .take(128)
            .map(|(name, n)| {
                json!({
                    "name":name,"rx":rate(n.received(),elapsed),"tx":rate(n.transmitted(),elapsed)
                })
            })
            .collect();
        #[cfg(windows)]
        let latency = disk.as_ref().and_then(|disk| disk.latency());
        #[cfg(not(windows))]
        let latency: Option<f64> = None;
        enqueue(
            &mut queue,
            json!({
                "hostId":host,"at":SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
                "interval":elapsed,"cpu":sys.global_cpu_usage().clamp(0.0,100.0),
                "availableGb":sys.available_memory() as f64/1073741824.0,"totalGb":sys.total_memory() as f64/1073741824.0,"diskMs":latency,
                "processes":top,"networks":nics
            }),
        );
        if let Some(ref mut file) = recording {
            if let Some(sample) = queue.pop_front() {
                writeln!(file, "{sample}")?;
                file.flush()?;
            }
            if once {
                break;
            }
            continue;
        }
        for _ in 0..20 {
            let Some(item) = queue.front() else { break };
            if previous.elapsed() > Duration::from_secs(2) {
                break;
            }
            let response = agent
                .post(&endpoint)
                .header("X-Agent-Key", &key)
                .send_json(item);
            match response {
                Ok(r) if r.status().is_success() => {
                    queue.pop_front();
                }
                Err(ureq::Error::StatusCode(400)) if !once => {
                    queue.pop_front();
                    eprintln!("Rejected sample; verify clock and host ID");
                }
                _ if once => return Err("Sample upload failed".into()),
                _ => {
                    eprintln!("Upload pending, {} samples buffered", queue.len());
                    break;
                }
            }
        }
        if once {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directional_mbps() {
        assert_eq!(rate(50_000_000, 5.0), 80.0);
    }
    #[test]
    fn offline_limit() {
        let mut queue = VecDeque::new();
        for i in 0..800 {
            enqueue(&mut queue, json!(i));
        }
        assert_eq!(queue.len(), 720);
        assert_eq!(queue.front(), Some(&json!(80)));
    }
}
