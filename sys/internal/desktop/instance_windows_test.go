//go:build windows

package desktop

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestInstanceHelper(t *testing.T) {
	config := os.Getenv("CORAL_INSTANCE_TEST_CONFIG")
	if config == "" {
		return
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	i, existing, err := acquireInstance(config)
	if err != nil || existing {
		t.Fatal("acquire", existing, err)
	}
	defer i.close()
	if err := os.WriteFile(config+".ready", []byte("ready"), 0600); err != nil {
		t.Fatal(err)
	}
	for timeLimit := time.Now().Add(12 * time.Second); time.Now().Before(timeLimit); {
		if state, _ := windows.WaitForSingleObject(i.open, 30); state == windows.WAIT_OBJECT_0 {
			os.WriteFile(config+".opened", []byte("opened"), 0600)
		}
		if state, _ := windows.WaitForSingleObject(i.quit, 30); state == windows.WAIT_OBJECT_0 {
			return
		}
	}
	t.Fatal("quit not received")
}

func TestRepeatedLaunchSignalsOnlyMatchingProfileAndQuitWaitsForOwner(t *testing.T) {
	root := t.TempDir()
	config := filepath.Join(root, "config.yaml")
	if err := os.WriteFile(config, []byte("data_dir: .\n"), 0600); err != nil {
		t.Fatal(err)
	}
	child := exec.Command(os.Args[0], "-test.run=^TestInstanceHelper$")
	child.Env = append(os.Environ(), "CORAL_INSTANCE_TEST_CONFIG="+config)
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { child.Process.Kill(); child.Wait() }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(config + ".ready"); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("owner did not initialize")
		}
		time.Sleep(20 * time.Millisecond)
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	i, existing, err := acquireInstance(config)
	if err != nil || !existing || i != nil {
		t.Fatal(existing, err)
	}
	for {
		if _, err := os.Stat(config + ".opened"); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("repeated launch did not signal open")
		}
		time.Sleep(20 * time.Millisecond)
	}
	other, existing, err := acquireInstance(filepath.Join(root, "different.yaml"))
	if err != nil || existing {
		t.Fatal("different profile did not isolate", existing, err)
	}
	other.close()
	if err := signalInstance(config, true); err != nil {
		t.Fatal(err)
	}
	if err := child.Wait(); err != nil {
		t.Fatal(err)
	}
}

func TestInstanceObjectsOnlyGrantCurrentUserAccess(t *testing.T) {
	name, attrs, err := instanceNames(filepath.Join(t.TempDir(), "config.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	control, _, err := attrs.SecurityDescriptor.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 || !strings.HasPrefix(name, `Local\Coral.`) {
		t.Fatal("instance must have a protected per-session DACL", name, control, err)
	}
	dacl, _, err := attrs.SecurityDescriptor.DACL()
	if err != nil || dacl == nil || dacl.AceCount != 1 {
		t.Fatal("instance must grant access to exactly one SID", dacl, err)
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(dacl, 0, &ace); err != nil {
		t.Fatal(err)
	}
	// Windows abbreviates well-known SIDs (for example the hosted runner's
	// Administrator SID) when formatting SDDL. Compare the actual SID instead.
	sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
	if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Mask != windows.GENERIC_ALL || !sid.Equals(user.User.Sid) {
		t.Fatal("instance grants access to a different user", attrs.SecurityDescriptor.String())
	}
}
