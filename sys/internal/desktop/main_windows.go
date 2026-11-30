//go:build windows

package desktop

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"coral/internal/coral"
	appruntime "coral/internal/runtime"
	"golang.org/x/sys/windows"
)

func Main(args []string) int {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := run(args); err != nil {
		log.Printf("启动失败：%v", err)
		for _, arg := range args {
			if arg == "--configure" || arg == "--quit" || strings.HasPrefix(arg, "--configure=") || strings.HasPrefix(arg, "--quit=") {
				// Installers own their error UI, including fully silent runs.
				return 1
			}
		}
		var diagnostic *diagnosticError
		if errors.As(err, &diagnostic) {
			showDiagnosticError(err.Error(), diagnostic.logFile)
		} else {
			showError("无法启动 Coral", err.Error())
		}
		return 1
	}
	return 0
}

type diagnosticError struct {
	cause   error
	logFile string
}

func (e *diagnosticError) Error() string { return e.cause.Error() }
func (e *diagnosticError) Unwrap() error { return e.cause }

func run(args []string) (runErr error) {
	flags := flag.NewFlagSet("coral-desktop", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	home := flags.String("profile-dir", "", "desktop profile directory")
	configPath := flags.String("config", "", "existing YAML configuration")
	dataDir := flags.String("data-dir", "", "existing knowledge-base data directory")
	configure := flags.Bool("configure", false, "create the installed profile without starting Coral")
	quit := flags.Bool("quit", false, "gracefully stop this desktop profile")
	noOpen := flags.Bool("no-open", false, "start without opening the browser")
	version := flags.Bool("version", false, "print version")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *version {
		fmt.Printf("coral-desktop %s\n", coral.Version)
		return nil
	}
	if flags.NArg() != 0 {
		return errors.New("未知参数")
	}
	if *home == "" {
		local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
		if err != nil {
			return err
		}
		*home = filepath.Join(local, "Coral")
	}
	absoluteHome, err := filepath.Abs(*home)
	if err != nil {
		return err
	}
	*home = absoluteHome
	if *quit {
		config := *configPath
		if config == "" {
			p, err := ReadProfile(*home)
			if os.IsNotExist(err) {
				return nil
			}
			if err != nil {
				return err
			}
			config = p.Config
		}
		return signalInstance(config, true)
	}
	if err := Configure(*home, *configPath, *dataDir); err != nil {
		return err
	}
	if *configure {
		return nil
	}
	p, err := ReadProfile(*home)
	if err != nil {
		return err
	}
	if *configPath != "" {
		p.Config = *configPath
	}
	config, err := coral.LoadConfig(p.Config)
	if err != nil {
		return fmt.Errorf("无法读取配置 %s：%w", p.Config, err)
	}
	instance, existing, err := acquireInstance(p.Config)
	if err != nil {
		return err
	}
	if existing {
		return nil
	}
	defer instance.close()
	logFile := filepath.Join(*home, "coral.log")
	file, err := os.OpenFile(logFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	log.SetOutput(file)
	defer log.SetOutput(os.Stderr)
	defer func() {
		if runErr != nil {
			log.Printf("启动失败：%v", runErr)
		}
	}()
	server, err := appruntime.Start(config, "")
	if err != nil {
		return &diagnosticError{cause: fmt.Errorf("无法监听 %s:%d。请检查端口是否被占用或配置是否可用。\n日志：%s\n\n%w", config.Server.Host, config.Server.Port, logFile, err), logFile: logFile}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer func() {
		shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		server.HTTP.Shutdown(shutdown)
	}()
	log.Printf("Coral %s 已启动：%s；数据：%s", coral.Version, server.BrowserURL(), config.DataDir)
	if err := runTray(instance, server, ctx, cancel, config.DataDir, logFile, !*noOpen); err != nil {
		return &diagnosticError{cause: err, logFile: logFile}
	}
	return nil
}
