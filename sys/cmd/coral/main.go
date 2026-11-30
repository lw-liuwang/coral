package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"coral/internal/coral"
	appruntime "coral/internal/runtime"
)

func run() error {
	flags := flag.NewFlagSet("coral", flag.ContinueOnError)
	configFile := flags.String("config", "", "YAML configuration file")
	stdio := flags.Bool("stdio", false, "serve MCP over standard input/output")
	version := flags.Bool("version", false, "print version")
	address := flags.String("listen", "", "HTTP address (for example 127.0.0.1:8300)")
	data := flags.String("data-dir", "", "knowledge-base data directory")
	if err := flags.Parse(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *version {
		fmt.Printf("coral %s (Go)\n", coral.Version)
		return nil
	}
	config, err := coral.LoadConfig(*configFile)
	if err != nil {
		return err
	}
	if *data != "" {
		config.DataDir, err = filepath.Abs(*data)
		if err != nil {
			return err
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *stdio {
		app, err := coral.NewApp(config)
		if err != nil {
			return err
		}
		return app.RunStdio(ctx)
	}
	server, err := appruntime.Start(config, *address)
	if err != nil {
		return err
	}
	fmt.Printf("coral: http://%s\nMCP: http://%s/mcp\n", server.Addr, server.Addr)
	return server.Wait(ctx)
}
func main() {
	if err := run(); err != nil {
		log.SetFlags(0)
		log.Printf("coral: %v", err)
		os.Exit(1)
	}
}
