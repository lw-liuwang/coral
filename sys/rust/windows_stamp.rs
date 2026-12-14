use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    mem::size_of,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    time::{Duration, SystemTime},
};

#[repr(C)]
#[derive(Default)]
struct BasicInfo {
    created: i64,
    accessed: i64,
    written: i64,
    changed: i64,
    attributes: u32,
}

#[repr(C)]
#[derive(Default)]
struct FileId {
    volume: u64,
    id: [u8; 16],
}

#[repr(C)]
#[derive(Default)]
struct StandardInfo {
    allocation_size: i64,
    end_of_file: i64,
    links: u32,
    delete_pending: u8,
    directory: u8,
}

pub struct EntryStamp {
    pub size: u64,
    pub modified: Option<SystemTime>,
    pub identity: Vec<u64>,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetFileInformationByHandleEx(
        handle: *mut c_void,
        class: i32,
        info: *mut c_void,
        size: u32,
    ) -> i32;
}

pub fn file_stamp(path: &Path) -> Option<EntryStamp> {
    let file = OpenOptions::new()
        .access_mode(0x80)
        .share_mode(7)
        .custom_flags(0x02200000)
        .open(path)
        .ok()?;
    opened_file_stamp(&file)
}

pub fn opened_file_stamp(file: &File) -> Option<EntryStamp> {
    let mut basic = BasicInfo::default();
    let mut id = FileId::default();
    let mut standard = StandardInfo::default();
    let basic_ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            0,
            (&mut basic as *mut BasicInfo).cast(),
            size_of::<BasicInfo>() as u32,
        )
    };
    let id_ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            18,
            (&mut id as *mut FileId).cast(),
            size_of::<FileId>() as u32,
        )
    };
    let standard_ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            1,
            (&mut standard as *mut StandardInfo).cast(),
            size_of::<StandardInfo>() as u32,
        )
    };
    if basic_ok == 0
        || id_ok == 0
        || standard_ok == 0
        || basic.attributes & 0x410 != 0
        || standard.directory != 0
    {
        return None;
    }
    let size = u64::try_from(standard.end_of_file).ok()?;
    let written = u64::try_from(basic.written).ok()?;
    let changed = u64::try_from(basic.changed).ok()?;
    let modified = SystemTime::UNIX_EPOCH
        .checked_sub(Duration::from_secs(11_644_473_600))?
        .checked_add(Duration::new(
            written / 10_000_000,
            (written % 10_000_000) as u32 * 100,
        ))?;
    Some(EntryStamp {
        size,
        modified: Some(modified),
        identity: vec![
            id.volume,
            u64::from_ne_bytes(id.id[..8].try_into().unwrap()),
            u64::from_ne_bytes(id.id[8..].try_into().unwrap()),
            changed,
            written,
        ],
    })
}
