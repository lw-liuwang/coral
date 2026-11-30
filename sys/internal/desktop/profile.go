package desktop

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"coral/internal/coral"
)

type Profile struct {
	Config string `json:"config"`
}

func profileFile(home string) string { return filepath.Join(home, "desktop.json") }

// Configure creates a profile once. Reinstallation never replaces the selection.
func Configure(home, configFile, dataDir string) error {
	var err error
	home, err = filepath.Abs(home)
	if err != nil {
		return err
	}
	if _, err := os.Stat(profileFile(home)); err == nil {
		_, err = ReadProfile(home)
		return err
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.MkdirAll(home, 0700); err != nil {
		return err
	}
	if configFile != "" && dataDir != "" {
		return errors.New("请选择已有配置文件或数据目录，不要同时指定")
	}
	if configFile != "" {
		var err error
		configFile, err = filepath.Abs(configFile)
		if err != nil {
			return err
		}
		if _, err = coral.LoadConfig(configFile); err != nil {
			return fmt.Errorf("无法读取所选配置：%w", err)
		}
	} else {
		configFile = filepath.Join(home, "config.yaml")
		if dataDir == "" {
			dataDir = filepath.Join(home, "data")
		}
		var err error
		dataDir, err = filepath.Abs(dataDir)
		if err != nil {
			return err
		}
		// JSON is valid YAML and quotes Windows paths without hand-built escapes.
		config := coral.DefaultConfig(dataDir)
		bytes, err := json.MarshalIndent(config, "", "  ")
		if err != nil {
			return err
		}
		if err = writeNew(configFile, append(bytes, '\n')); err != nil && !os.IsExist(err) {
			return err
		}
		if _, err = coral.LoadConfig(configFile); err != nil {
			return err
		}
	}
	bytes, _ := json.MarshalIndent(Profile{Config: configFile}, "", "  ")
	if err := writeNew(profileFile(home), append(bytes, '\n')); err != nil && !os.IsExist(err) {
		return err
	}
	return nil
}

func ReadProfile(home string) (Profile, error) {
	var p Profile
	bytes, err := os.ReadFile(profileFile(home))
	if err != nil {
		return p, err
	}
	if err = json.Unmarshal(bytes, &p); err != nil {
		return p, err
	}
	if p.Config == "" || !filepath.IsAbs(p.Config) {
		return p, errors.New("桌面配置中的 config 必须是绝对路径")
	}
	return p, nil
}

func writeNew(name string, bytes []byte) error {
	return writeNewWithPublisher(name, bytes, publishNew)
}

// Write and sync a private sibling before publishing the final name. Readers
// never observe partial JSON, and competing first launches cannot replace it.
func writeNewWithPublisher(name string, bytes []byte, publish func(string, string) error) error {
	file, err := os.CreateTemp(filepath.Dir(name), ".coral-profile-*")
	if err != nil {
		return err
	}
	temporary := file.Name()
	defer os.Remove(temporary)
	_, writeErr := file.Write(bytes)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return publish(temporary, name)
}

func profileKey(path, sid string) (string, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	if resolved, e := filepath.EvalSymlinks(path); e == nil {
		path = resolved
	}
	bytes := sha256.Sum256([]byte(sid + "\x00" + strings.ToLower(filepath.Clean(path))))
	return hex.EncodeToString(bytes[:16]), nil
}
