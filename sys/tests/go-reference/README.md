This directory preserves the Go backend and its tests at the start of the Rust migration. It is test-only. The Rust program does not compile, load, or start it.

Keep this reference fixed. Run its optional checks with `npm run test:reference:go`. These checks need Go and do not validate the Rust backend. Native Rust tests and client tests validate the current program.
