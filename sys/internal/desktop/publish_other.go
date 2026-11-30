//go:build !windows

package desktop

import "os"

func publishNew(temporary, name string) error { return os.Link(temporary, name) }
