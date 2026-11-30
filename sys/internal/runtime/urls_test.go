package appruntime

import (
	"net"
	"reflect"
	"testing"

	"coral/internal/coral"
)

func TestWildcardURLsRespectAddressFamilyAndFilterUnusableAddresses(t *testing.T) {
	var ips []net.IP
	for _, text := range []string{"127.0.0.1", "::1", "0.0.0.0", "::", "169.254.1.2", "fe80::1234", "224.0.0.1", "ff02::1", "192.168.1.23", "192.168.1.23", "fd12::23", "2001:db8::23"} {
		ips = append(ips, net.ParseIP(text))
	}
	for _, test := range []struct {
		host string
		want []string
	}{
		{"0.0.0.0", []string{"http://192.168.1.23:9345"}},
		{"::", []string{"http://192.168.1.23:9345", "http://[2001:db8::23]:9345", "http://[fd12::23]:9345"}},
		{"", []string{"http://192.168.1.23:9345", "http://[2001:db8::23]:9345", "http://[fd12::23]:9345"}},
	} {
		if got := wildcardURLs(test.host, "9345", ips); !reflect.DeepEqual(got, test.want) {
			t.Fatalf("%q: got %v; want %v", test.host, got, test.want)
		}
	}
}

func TestWildcardURLsFallBackToMatchingLoopback(t *testing.T) {
	for _, test := range []struct{ host, want string }{{"0.0.0.0", "http://127.0.0.1:9456"}, {"::", "http://[::1]:9456"}, {"", "http://127.0.0.1:9456"}} {
		got := wildcardURLs(test.host, "9456", []net.IP{net.IPv4zero, net.IPv6loopback})
		if len(got) != 1 || got[0] != test.want {
			t.Fatal(test.host, got)
		}
	}
}

func TestUsableURLsKeepExplicitHostnameAndListenOverrideWithoutDNS(t *testing.T) {
	config := coral.DefaultConfig("unused")
	config.Server.Host = "coral-host-does-not-exist.invalid"
	config.Server.Port = 9123
	got, err := UsableURLs(config, "")
	if err != nil || len(got) != 1 || got[0] != "http://coral-host-does-not-exist.invalid:9123" {
		t.Fatal(got, err)
	}
	got, err = UsableURLs(config, "[2001:db8::5]:9988")
	if err != nil || len(got) != 1 || got[0] != "http://[2001:db8::5]:9988" {
		t.Fatal(got, err)
	}
	for _, address := range []string{"127.0.0.1:0", "localhost:http", "127.0.0.1:65536", "not-an-address"} {
		if _, err := UsableURLs(config, address); err == nil {
			t.Fatal("invalid print address accepted", address)
		}
	}
}
