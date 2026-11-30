//go:build windows

package main

import (
	"os"

	"coral/internal/desktop"
)

func main() { os.Exit(desktop.Main(os.Args[1:])) }
