//go:build windows

package desktop

import "golang.org/x/sys/windows"

func publishNew(temporary, name string) error {
	source, err := windows.UTF16PtrFromString(temporary)
	if err != nil {
		return err
	}
	target, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return err
	}
	// Without REPLACE_EXISTING, the winning first launch keeps its file. The
	// temporary is already synced; WRITE_THROUGH also completes the rename.
	return windows.MoveFileEx(source, target, windows.MOVEFILE_WRITE_THROUGH)
}
