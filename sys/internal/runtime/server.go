package appruntime

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"

	"coral/internal/coral"
)

// Server owns the listener and HTTP lifetime shared by the CLI and desktop app.
type Server struct {
	HTTP *http.Server
	Addr net.Addr
	done chan error
}

func Start(config coral.Config, address string) (*Server, error) {
	if address == "" {
		address = net.JoinHostPort(config.Server.Host, fmt.Sprint(config.Server.Port))
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return nil, err
	}
	app, err := coral.NewApp(config)
	if err != nil {
		listener.Close()
		return nil, err
	}
	httpServer := &http.Server{Handler: app, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 64 * 1024}
	s := &Server{HTTP: httpServer, Addr: listener.Addr(), done: make(chan error, 1)}
	go func() { s.done <- httpServer.Serve(listener) }()
	return s, nil
}

func (s *Server) Wait(ctx context.Context) error {
	select {
	case err := <-s.done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return s.HTTP.Shutdown(shutdown)
	}
}

// BrowserURL substitutes a loopback address for wildcard listeners.
func (s *Server) BrowserURL() string {
	host, port, _ := net.SplitHostPort(s.Addr.String())
	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port)
}
