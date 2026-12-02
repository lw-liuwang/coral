package appruntime

import (
	"net"
	"reflect"
	"sort"
	"strconv"
	"testing"
)

func FuzzWildcardURLSets(f *testing.F) {
	f.Add([]byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}, byte(0), uint16(8300))
	f.Add([]byte{}, byte(2), uint16(1))
	f.Fuzz(func(t *testing.T, choices []byte, family byte, portValue uint16) {
		if len(choices) > 64 {
			t.Skip()
		}
		catalog := []struct {
			ip           string
			usable, ipv4 bool
		}{
			{"127.0.0.1", false, true}, {"::1", false, false},
			{"0.0.0.0", false, true}, {"::", false, false},
			{"169.254.1.2", false, true}, {"fe80::1", false, false},
			{"224.0.0.1", false, true}, {"ff02::1", false, false},
			{"192.168.1.23", true, true}, {"192.0.2.23", true, true},
			{"fd12::23", true, false}, {"2001:db8::23", true, false},
		}
		host := []string{"", "0.0.0.0", "::"}[int(family)%3]
		port := strconv.Itoa(int(portValue)%65535 + 1)
		ips := []net.IP{}
		expected := map[string]bool{}
		for _, choice := range choices {
			item := catalog[int(choice)%len(catalog)]
			ips = append(ips, net.ParseIP(item.ip))
			if item.usable && (host != "0.0.0.0" || item.ipv4) {
				address := item.ip
				if !item.ipv4 {
					address = "[" + address + "]"
				}
				expected["http://"+address+":"+port] = true
			}
		}
		if len(expected) == 0 {
			address := "127.0.0.1"
			if host == "::" {
				address = "[::1]"
			}
			expected["http://"+address+":"+port] = true
		}
		want := []string{}
		for address := range expected {
			want = append(want, address)
		}
		sort.Strings(want)
		for iteration := 0; iteration < 2; iteration++ {
			if got := wildcardURLs(host, port, ips); !reflect.DeepEqual(got, want) {
				t.Fatalf("host=%q inputs=%v: got %v, want %v", host, ips, got, want)
			}
			// Discovery order and duplicate interfaces cannot change the address set.
			for left, right := 0, len(ips)-1; left < right; left, right = left+1, right-1 {
				ips[left], ips[right] = ips[right], ips[left]
			}
			ips = append(ips, ips...)
		}
	})
}
