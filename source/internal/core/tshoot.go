package core

import (
	"regexp"
)

const TshootRedacted = "<removed>"

// A secret written in free text (an FRR configuration, a command's output).  After the word may come a key id and "md5"
// (ip ospf message-digest-key 1 md5 SECRET) and an encryption type (password 7 HASH): they are skipped, the secret is
// what follows.
var tshootSecretText = regexp.MustCompile(`(?i)\b(password|passwd|secret|md5|community|key|auth-key)([ =:]+)(?:[0-9]{1,3} )?(?:md5 )?(?:[0-9] )?(\S+)`)

// redactText removes the secrets written in free text.
func RedactText(s string) (string, int) {
	n := 0
	out := tshootSecretText.ReplaceAllStringFunc(s, func(m string) string {
		n++
		p := tshootSecretText.FindStringSubmatch(m)
		return p[1] + p[2] + TshootRedacted
	})
	return out, n
}
