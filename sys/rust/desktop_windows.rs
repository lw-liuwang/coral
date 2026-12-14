#[path = "desktop_win32.rs"]
mod win32;

use coral::{config::Config, web::App};
use sha2::{Digest, Sha256};
use std::{
    cell::{Cell, RefCell},
    ffi::{OsStr, OsString, c_void},
    fs::{File, OpenOptions},
    io::Write,
    mem::{size_of, zeroed},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    thread,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;
use win32::*;

const WM_TRAY: u32 = 0x8001;
const WM_SERVER_STOPPED: u32 = 0x8002;
const WM_OPEN_BROWSER: u32 = 0x8003;
const SYNCHRONIZE: u32 = 0x0010_0000;
const ERROR_FILE_NOT_FOUND: u32 = 2;

thread_local! {
    static CURRENT: Cell<*const Tray> = const { Cell::new(null()) };
}

fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

fn last_error(action: &str) -> String {
    format!("{action}: {}", std::io::Error::last_os_error())
}

struct OwnedHandle(Handle);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

struct LocalMemory(*mut c_void);

impl Drop for LocalMemory {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

fn user_sid() -> Result<String, String> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), 8, &mut token) } == 0 {
        return Err(last_error("Cannot read the current Windows user"));
    }
    let token = OwnedHandle(token);
    let mut needed = 0;
    unsafe { GetTokenInformation(token.0, 1, null_mut(), 0, &mut needed) };
    if needed == 0 {
        return Err(last_error("Cannot read the Windows user identifier"));
    }
    let mut data = vec![0usize; (needed as usize).div_ceil(size_of::<usize>())];
    if unsafe { GetTokenInformation(token.0, 1, data.as_mut_ptr().cast(), needed, &mut needed) }
        == 0
    {
        return Err(last_error("Cannot read the Windows user identifier"));
    }
    let sid = unsafe { data.as_ptr().cast::<Handle>().read() };
    let mut text = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(last_error("Cannot format the Windows user identifier"));
    }
    let _memory = LocalMemory(text.cast());
    let mut length = 0;
    unsafe {
        while *text.add(length) != 0 {
            length += 1;
        }
        Ok(String::from_utf16_lossy(std::slice::from_raw_parts(
            text, length,
        )))
    }
}

fn instance_name(config_path: &Path) -> Result<(String, String), String> {
    let sid = user_sid()?;
    let path = coral::config::absolute(config_path).map_err(|error| error.to_string())?;
    let path = path.canonicalize().unwrap_or(path);
    let path = path
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .to_lowercase();
    let mut hash = Sha256::new();
    hash.update(sid.as_bytes());
    hash.update([0]);
    hash.update(path.as_bytes());
    Ok((format!(r"Local\Coral.{:x}", hash.finalize()), sid))
}

struct Instance {
    mutex: OwnedHandle,
    open: OwnedHandle,
    quit: OwnedHandle,
}

impl Drop for Instance {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.open.0);
            CloseHandle(self.quit.0);
            self.open.0 = null_mut();
            self.quit.0 = null_mut();
            ReleaseMutex(self.mutex.0);
        }
    }
}

impl Instance {
    fn acquire(config_path: &Path, open_browser: bool) -> Result<Option<Self>, String> {
        let (name, sid) = instance_name(config_path)?;
        let descriptor_text = wide(format!("D:P(A;;GA;;;{sid})"));
        let mut descriptor = null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                descriptor_text.as_ptr(),
                1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(last_error("Cannot protect the Coral desktop controls"));
        }
        let _descriptor = LocalMemory(descriptor);
        let attributes = SecurityAttributes {
            length: size_of::<SecurityAttributes>() as u32,
            descriptor,
            inherit: 0,
        };
        let mutex_name = wide(&name);
        let mutex = unsafe { CreateMutexW(&attributes, 1, mutex_name.as_ptr()) };
        let status = unsafe { GetLastError() };
        if mutex.is_null() {
            return Err(last_error("Cannot create the Coral desktop lock"));
        }
        let existed = status == 183;
        let mutex = OwnedHandle(mutex);
        if existed {
            drop(mutex);
            if open_browser {
                signal(config_path, false)?;
            }
            return Ok(None);
        }
        let make_event = |suffix: &str| {
            let handle = unsafe {
                CreateEventW(&attributes, 0, 0, wide(format!("{name}.{suffix}")).as_ptr())
            };
            if handle.is_null() {
                Err(last_error("Cannot create a Coral desktop control"))
            } else {
                Ok(OwnedHandle(handle))
            }
        };
        let events =
            make_event("Open").and_then(|open| make_event("Quit").map(|quit| (open, quit)));
        match events {
            Ok((open, quit)) => Ok(Some(Self { mutex, open, quit })),
            Err(error) => {
                unsafe { ReleaseMutex(mutex.0) };
                Err(error)
            }
        }
    }
}

fn signal(config_path: &Path, quitting: bool) -> Result<(), String> {
    let (name, _) = instance_name(config_path)?;
    let event_name = wide(format!("{name}.{}", if quitting { "Quit" } else { "Open" }));
    let mutex_name = wide(name);
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let event = unsafe { OpenEventW(2, 0, event_name.as_ptr()) };
        if !event.is_null() {
            let event = OwnedHandle(event);
            if unsafe { SetEvent(event.0) } == 0 {
                return Err(last_error("Cannot signal Coral"));
            }
            if !quitting {
                return Ok(());
            }
            let mutex = unsafe { OpenMutexW(SYNCHRONIZE | 1, 0, mutex_name.as_ptr()) };
            if mutex.is_null() {
                return if unsafe { GetLastError() } == ERROR_FILE_NOT_FOUND {
                    Ok(())
                } else {
                    Err(last_error("Cannot wait for Coral to exit"))
                };
            }
            let mutex = OwnedHandle(mutex);
            return match unsafe { WaitForSingleObject(mutex.0, 10_000) } {
                0 | 0x80 => {
                    unsafe { ReleaseMutex(mutex.0) };
                    Ok(())
                }
                0x102 => Err("Coral is still stopping. Please try again.".into()),
                _ => Err(last_error("Cannot wait for Coral to exit")),
            };
        }
        if unsafe { GetLastError() } != ERROR_FILE_NOT_FOUND {
            return Err(last_error("Cannot open the Coral desktop control"));
        }
        let mutex = unsafe { OpenMutexW(SYNCHRONIZE, 0, mutex_name.as_ptr()) };
        if mutex.is_null() {
            return if unsafe { GetLastError() } == ERROR_FILE_NOT_FOUND {
                if quitting {
                    Ok(())
                } else {
                    Err("Coral stopped during startup. Please open it again.".into())
                }
            } else {
                Err(last_error("Cannot check the Coral desktop lock"))
            };
        }
        drop(OwnedHandle(mutex));
        if Instant::now() >= deadline {
            return Err("Coral is still starting. Please try again.".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
}

pub fn quit(config_path: &Path) -> Result<(), String> {
    signal(config_path, true)
}

pub fn default_data_dir() -> Result<PathBuf, String> {
    let documents = Guid {
        data1: 0xfdd3_9ad0,
        data2: 0x238f,
        data3: 0x46af,
        data4: [0xad, 0xb4, 0x6c, 0x85, 0x48, 0x03, 0x69, 0xc7],
    };
    let mut text = null_mut();
    let result = unsafe { SHGetKnownFolderPath(&documents, 0, null_mut(), &mut text) };
    if result < 0 {
        return Err(format!(
            "Cannot find the Documents folder (0x{:08x})",
            result as u32
        ));
    }
    let mut length = 0;
    unsafe {
        while *text.add(length) != 0 {
            length += 1;
        }
        let path = OsString::from_wide(std::slice::from_raw_parts(text, length));
        CoTaskMemFree(text.cast());
        Ok(PathBuf::from(path).join("Coral"))
    }
}

pub fn show_error(message: &str) {
    unsafe {
        MessageBoxW(
            null_mut(),
            wide(message).as_ptr(),
            wide("Coral").as_ptr(),
            0x10,
        )
    };
}

fn open_path(path: impl AsRef<OsStr>) -> Result<(), String> {
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            wide("open").as_ptr(),
            wide(path).as_ptr(),
            null(),
            null(),
            1,
        )
    } as usize;
    if result <= 32 {
        Err(format!(
            "Cannot open the selected item (Windows error {result})"
        ))
    } else {
        Ok(())
    }
}

struct Tray {
    window: Cell<Handle>,
    icon: Handle,
    open_event: Handle,
    quit_event: Handle,
    url: String,
    data_dir: PathBuf,
    log_path: PathBuf,
    log: RefCell<File>,
    stop: RefCell<Option<oneshot::Sender<()>>>,
    stopping: Cell<bool>,
    taskbar_created: u32,
}

impl Tray {
    fn icon_data(&self) -> IconData {
        let mut data: IconData = unsafe { zeroed() };
        data.size = size_of::<IconData>() as u32;
        data.window = self.window.get();
        data.id = 1;
        data.flags = 1 | 2 | 4 | 0x80;
        data.callback = WM_TRAY;
        data.icon = self.icon;
        data.version = 4;
        let tip = wide(if self.stopping.get() {
            "Coral - Stopping"
        } else {
            "Coral"
        });
        data.tip[..tip.len()].copy_from_slice(&tip);
        data
    }

    fn add_icon(&self) -> Result<(), String> {
        let data = self.icon_data();
        if unsafe { Shell_NotifyIconW(0, &data) } == 0 {
            return Err(last_error("Cannot show the Coral tray icon"));
        }
        unsafe { Shell_NotifyIconW(4, &data) };
        Ok(())
    }

    fn log(&self, message: &str) {
        write_log(&mut self.log.borrow_mut(), message);
    }

    fn open(&self) {
        if self.stopping.get() {
            return;
        }
        if let Err(error) = open_path(&self.url) {
            self.log(&error);
            show_error(&format!(
                "Cannot open the browser. Open this address in a browser:\n\n{}",
                self.url
            ));
        }
    }

    fn stop(&self) {
        if self.stopping.replace(true) {
            return;
        }
        self.log("Stopping Coral");
        unsafe { Shell_NotifyIconW(1, &self.icon_data()) };
        if let Some(stop) = self.stop.borrow_mut().take() {
            let _ = stop.send(());
        }
    }

    fn menu(&self) {
        let menu = unsafe { CreatePopupMenu() };
        if menu.is_null() {
            return;
        }
        for (index, text) in ["Open Coral", "Open data folder", "View log", "Quit Coral"]
            .iter()
            .enumerate()
        {
            unsafe {
                AppendMenuW(
                    menu,
                    if self.stopping.get() { 3 } else { 0 },
                    index + 1,
                    wide(text).as_ptr(),
                )
            };
        }
        let mut point = Point::default();
        unsafe {
            GetCursorPos(&mut point);
            SetForegroundWindow(self.window.get());
        }
        let selected = unsafe {
            TrackPopupMenu(
                menu,
                0x100 | 2,
                point.x,
                point.y,
                0,
                self.window.get(),
                null(),
            )
        };
        unsafe {
            DestroyMenu(menu);
            PostMessageW(self.window.get(), 0, 0, 0);
        }
        let result = match selected {
            1 => {
                self.open();
                Ok(())
            }
            2 => open_path(self.data_dir.as_os_str()),
            3 => open_path(self.log_path.as_os_str()),
            4 => {
                self.stop();
                Ok(())
            }
            _ => Ok(()),
        };
        if let Err(error) = result {
            self.log(&error);
            show_error(&error);
        }
    }
}

unsafe extern "system" fn window_proc(
    window: Handle,
    message: u32,
    w_param: usize,
    l_param: isize,
) -> isize {
    CURRENT.with(|current| {
        let pointer = current.get();
        if pointer.is_null() {
            return unsafe { DefWindowProcW(window, message, w_param, l_param) };
        }
        let tray = unsafe { &*pointer };
        if message == tray.taskbar_created && message != 0 {
            if let Err(error) = tray.add_icon() {
                tray.log(&error);
                tray.stop();
            }
            return 0;
        }
        match message {
            WM_OPEN_BROWSER => tray.open(),
            WM_TRAY => match l_param as u32 & 0xffff {
                0x0203 | 0x0400 | 0x0401 => tray.open(),
                0x0205 | 0x007b => tray.menu(),
                _ => {}
            },
            0x0113 => {
                if unsafe { WaitForSingleObject(tray.quit_event, 0) } == 0 {
                    tray.stop();
                }
                if unsafe { WaitForSingleObject(tray.open_event, 0) } == 0 {
                    tray.open();
                }
            }
            0x0010 => tray.stop(),
            0x0011 => return 1,
            0x0016 if w_param != 0 => tray.stop(),
            WM_SERVER_STOPPED => {
                unsafe { DestroyWindow(window) };
            }
            0x0002 => {
                unsafe { PostQuitMessage(0) };
            }
            _ => return unsafe { DefWindowProcW(window, message, w_param, l_param) },
        }
        0
    })
}

struct WindowResources {
    window: Handle,
    icon: Handle,
    owned_icon: bool,
    class_name: Vec<u16>,
    module: Handle,
}

impl Drop for WindowResources {
    fn drop(&mut self) {
        CURRENT.with(|current| current.set(null()));
        unsafe {
            if !self.window.is_null() && IsWindow(self.window) != 0 {
                DestroyWindow(self.window);
            }
            UnregisterClassW(self.class_name.as_ptr(), self.module);
            if self.owned_icon {
                DestroyIcon(self.icon);
            }
        }
    }
}

pub fn run(
    config: Config,
    config_path: &Path,
    profile_dir: &Path,
    open_browser: bool,
) -> Result<(), String> {
    let result = run_inner(config, config_path, profile_dir, open_browser);
    if let Err(error) = &result
        && let Ok(mut log) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(profile_dir.join("coral.log"))
    {
        write_log(&mut log, error);
    }
    result
}

fn write_log(log: &mut File, message: &str) {
    let _ = writeln!(
        log,
        "{} {message}",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    );
}

fn run_inner(
    config: Config,
    config_path: &Path,
    profile_dir: &Path,
    open_browser: bool,
) -> Result<(), String> {
    let Some(instance) = Instance::acquire(config_path, open_browser)? else {
        return Ok(());
    };
    let log_path = profile_dir.join("coral.log");
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| format!("Cannot open {}: {error}", log_path.display()))?;
    let host = match config.server.host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST).to_string(),
        Ok(IpAddr::V6(ip)) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST).to_string(),
        _ => config.server.host.clone(),
    };
    let url = format!(
        "http://{}:{}",
        if host.contains(':') {
            format!("[{host}]")
        } else {
            host
        },
        config.server.port
    );
    let data_dir = config.data_dir.clone();
    let address = (config.server.host.clone(), config.server.port);
    let app = App::new(config).map_err(|error| error.to_string())?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("Cannot start Coral: {error}"))?;
    let listener = runtime
        .block_on(tokio::net::TcpListener::bind((
            address.0.as_str(),
            address.1,
        )))
        .map_err(|error| format!("Cannot start Coral on {}:{}: {error}", address.0, address.1))?;
    let module = unsafe { GetModuleHandleW(null()) };
    if module.is_null() {
        return Err(last_error("Cannot find the Coral application"));
    }
    let icon_path = std::env::current_exe()
        .map_err(|error| error.to_string())?
        .with_file_name("coral.ico");
    let loaded_icon = unsafe {
        LoadImageW(
            null_mut(),
            wide(icon_path.as_os_str()).as_ptr(),
            1,
            32,
            32,
            0x10,
        )
    };
    let icon = if loaded_icon.is_null() {
        unsafe { LoadIconW(null_mut(), 32512usize as *const u16) }
    } else {
        loaded_icon
    };
    let class_name = wide("CoralDesktopWindow");
    let class = WindowClass {
        size: size_of::<WindowClass>() as u32,
        style: 0,
        procedure: Some(window_proc),
        class_extra: 0,
        window_extra: 0,
        instance: module,
        icon,
        cursor: null_mut(),
        background: null_mut(),
        menu_name: null(),
        class_name: class_name.as_ptr(),
        small_icon: icon,
    };
    if unsafe { RegisterClassExW(&class) } == 0 {
        let error = last_error("Cannot create the Coral tray class");
        if !loaded_icon.is_null() {
            unsafe { DestroyIcon(loaded_icon) };
        }
        return Err(error);
    }
    let mut resources = WindowResources {
        window: null_mut(),
        icon,
        owned_icon: !loaded_icon.is_null(),
        class_name,
        module,
    };
    let (stop, stopped) = oneshot::channel();
    let tray = Tray {
        window: Cell::new(null_mut()),
        icon,
        open_event: instance.open.0,
        quit_event: instance.quit.0,
        url,
        data_dir,
        log_path,
        log: RefCell::new(log),
        stop: RefCell::new(Some(stop)),
        stopping: Cell::new(false),
        taskbar_created: unsafe { RegisterWindowMessageW(wide("TaskbarCreated").as_ptr()) },
    };
    CURRENT.with(|current| current.set(&tray));
    let window = unsafe {
        CreateWindowExW(
            0x80,
            resources.class_name.as_ptr(),
            wide("Coral").as_ptr(),
            0x8000_0000,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            module,
            null_mut(),
        )
    };
    if window.is_null() {
        return Err(last_error("Cannot create the Coral tray window"));
    }
    resources.window = window;
    tray.window.set(window);
    tray.add_icon()?;
    let result = run_loop(&tray, listener, app, stopped, &runtime, open_browser);
    unsafe { Shell_NotifyIconW(2, &tray.icon_data()) };
    if result.is_ok() {
        tray.log("Coral stopped");
    }
    drop(resources);
    result
}

fn run_loop(
    tray: &Tray,
    listener: tokio::net::TcpListener,
    app: std::sync::Arc<App>,
    stopped: oneshot::Receiver<()>,
    runtime: &tokio::runtime::Runtime,
    open_browser: bool,
) -> Result<(), String> {
    let window = tray.window.get();
    if unsafe { SetTimer(window, 1, 100, null()) } == 0 {
        return Err(last_error("Cannot monitor Coral desktop controls"));
    }
    let window_address = window as usize;
    let server = runtime.spawn(async move {
        let (stop, stopping) = oneshot::channel();
        let serving = coral::runtime::serve(listener, app.router(), stopping);
        tokio::pin!(serving);
        let result = tokio::select! {
            result = &mut serving => result.map_err(|error| error.to_string()),
            _ = stopped => {
                let _ = stop.send(());
                tokio::time::timeout(Duration::from_secs(5), &mut serving).await
                    .map_err(|_| "Coral stopped after the server shutdown timeout".to_string())
                    .and_then(|result| result.map_err(|error| error.to_string()))
            }
        };
        unsafe { PostMessageW(window_address as Handle, WM_SERVER_STOPPED, 0, 0) };
        result
    });
    tray.log(&format!("Coral {} started at {}", coral::VERSION, tray.url));
    if open_browser {
        unsafe { PostMessageW(window, WM_OPEN_BROWSER, 0, 0) };
    }
    let mut message: Message = unsafe { zeroed() };
    let loop_result = loop {
        let result = unsafe { GetMessageW(&mut message, null_mut(), 0, 0) };
        if result == -1 {
            break Err(last_error("Cannot process Coral desktop messages"));
        }
        if result == 0 {
            break Ok(());
        }
        unsafe {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    };
    tray.stop();
    let result = runtime
        .block_on(server)
        .map_err(|error| format!("Coral server stopped unexpectedly: {error}"))?;
    loop_result.and(result)
}
