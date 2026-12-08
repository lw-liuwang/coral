package coral

import (
	"reflect"
	"strings"
	"testing"
)

func FuzzRecoveryRetainsTransferDetails(f *testing.F) {
	f.Add("notes/original.md", ".coral-transfer-recovery.tmp/captured", true, false)
	f.Add("中文😀.md", "renamed.md", false, true)
	f.Fuzz(func(t *testing.T, from, retained string, transferPartial, conflict bool) {
		transfer := map[string]any{"partial": transferPartial, "from": from, "retained_paths": []string{retained}, "completed": false}
		cause := &AppError{Status: 409, Message: "移动期间内容已变化", Details: map[string]any{"transfer_recovery": transfer}}
		before := string(jsonBytes(cause.Details))
		conflicts := []map[string]string{}
		if conflict {
			conflicts = append(conflicts, map[string]string{"uri": from, "reason": "内容已变化"})
		}
		got := appError(recoveryError(cause, "operation", conflicts, []string{from}))
		if got.Status != 409 || !reflect.DeepEqual(got.Details["transfer_recovery"], transfer) || string(jsonBytes(cause.Details)) != before {
			t.Fatalf("wrapping lost or changed recovery state: %+v", got)
		}
		partial := transferPartial || conflict
		if got.Details["recovery"].(map[string]any)["partial"] != partial || strings.Contains(got.Message, "部分更改未撤回") != partial {
			t.Fatalf("recovery result misreported: %+v", got)
		}
	})
}
