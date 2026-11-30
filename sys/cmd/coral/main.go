package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"coral/internal/coral"
	appruntime "coral/internal/runtime"
)

func run() error {
	return runArgs(os.Args[1:], os.Stdout)
}

func runArgs(args []string, output io.Writer) error {
	flags := flag.NewFlagSet("coral", flag.ContinueOnError)
	configFile := flags.String("config", "", "YAML configuration file")
	stdio := flags.Bool("stdio", false, "serve MCP over standard input/output")
	version := flags.Bool("version", false, "print version")
	address := flags.String("listen", "", "HTTP address (for example 127.0.0.1:8300)")
	data := flags.String("data-dir", "", "knowledge-base data directory")
	printURLs := flags.Bool("print-urls", false, "print configured HTTP and MCP URLs without starting Coral")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *stdio && *printURLs {
		return errors.New("--stdio and --print-urls cannot be used together")
	}
	if *version {
		fmt.Fprintf(output, "coral %s (Go)\n", coral.Version)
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
	if *printURLs {
		urls, err := appruntime.UsableURLs(config, *address)
		if err != nil {
			return err
		}
		for _, url := range urls {
			fmt.Fprintf(output, "coral: %s\nMCP: %s/mcp\n", url, url)
		}
		return nil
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
	fmt.Fprintf(output, "coral: http://%s\nMCP: http://%s/mcp\n", server.Addr, server.Addr)
	return server.Wait(ctx)
}
func main() {
	if err := run(); err != nil {
		log.SetFlags(0)
		log.Printf("coral: %v", err)
		os.Exit(1)
	}
}
