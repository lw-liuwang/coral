package appruntime

import (
	"fmt"
	"net"
	"net/url"
	"sort"
	"strconv"

	"coral/internal/coral"
)

// UsableURLs reports configured addresses without binding a listener, resolving
// hostnames, or opening the knowledge store.
func UsableURLs(config coral.Config, override string) ([]string, error) {
	address := override
	if address == "" {
		address = net.JoinHostPort(config.Server.Host, strconv.Itoa(config.Server.Port))
	}
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	parsed, err := strconv.Atoi(port)
	if err != nil || parsed < 1 || parsed > 65535 {
		return nil, fmt.Errorf("--print-urls requires a numeric port between 1 and 65535")
	}
	ip := net.ParseIP(host)
	if host != "" && (ip == nil || !ip.IsUnspecified()) {
		return []string{httpURL(host, port)}, nil
	}
	return wildcardURLs(host, port, activeInterfaceIPs()), nil
}

func activeInterfaceIPs() []net.IP {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var ips []net.IP
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, address := range addresses {
			switch address := address.(type) {
			case *net.IPNet:
				ips = append(ips, address.IP)
			case *net.IPAddr:
				ips = append(ips, address.IP)
			}
		}
	}
	return ips
}

func wildcardURLs(host, port string, ips []net.IP) []string {
	wildcard := net.ParseIP(host)
	// Go's tcp listener uses dual-stack IPv6 wildcards on supported Windows
	// and Ubuntu/Debian systems, so IPv4 LAN addresses remain usable for ::.
	allFamilies := host == "" || host == "::"
	ipv4 := wildcard != nil && wildcard.To4() != nil
	seen := map[string]bool{}
	var urls []string
	for _, ip := range ips {
		if !ip.IsGlobalUnicast() || (!allFamilies && (ip.To4() != nil) != ipv4) {
			continue
		}
		endpoint := httpURL(ip.String(), port)
		if !seen[endpoint] {
			urls = append(urls, endpoint)
			seen[endpoint] = true
		}
	}
	if len(urls) == 0 {
		fallback := "127.0.0.1"
		if host == "::" {
			fallback = "::1"
		}
		urls = append(urls, httpURL(fallback, port))
	}
	sort.Strings(urls)
	return urls
}

func httpURL(host, port string) string {
	return (&url.URL{Scheme: "http", Host: net.JoinHostPort(host, port)}).String()
}
