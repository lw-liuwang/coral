# Additional license texts

These crate archives omit their license text. The release script uses the copies in this directory. It does not download them during a build.

| File | Crates | Source |
| --- | --- | --- |
| include-dir-LICENSE | include_dir 0.7.4, include_dir_macros 0.7.4 | [Upstream license](https://github.com/Michael-F-Bryan/include_dir/blob/d742c6fffce99ee89da91b934e7ce6fb2a82680c/LICENSE) |
| simd-LICENSE | uuid-simd 0.8.0, vsimd 0.8.0 | [Upstream license](https://github.com/Nugine/simd/blob/d74c030d9dc4f3cae02146d1f497ff62726ef09a/LICENSE) |
| winapi-LICENSE-MIT | winapi-x86_64-pc-windows-gnu 0.4.0 | [Upstream MIT license](https://github.com/retep998/winapi-rs/blob/9497609ef44cc9bcd16cd2411c0ee6ccaf5483aa/LICENSE-MIT) |

The include-dir and simd source revisions match `.cargo_vcs_info.json` in the crate archives. The winapi revision has the same package manifest as version 0.4.0. That crate archive has no `.cargo_vcs_info.json`.
