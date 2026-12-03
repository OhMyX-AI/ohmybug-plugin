#!/bin/bash
# Run me after touching secret-scan.sh: `hooks/secret-scan-test.sh`
#
# Tokens are glued together at run time, so this public file never holds a
# string that a secret scanner (ours, or a push protection) reads as a key.
set -u
G=$(cd "$(dirname "$0")" && pwd)
fails=0

AWS="AKIA""QWERTYUIOPASDFGH"
GHP="ghp_""$(printf 'a%.0s' $(seq 1 36))"
PEM="-----BEGIN RSA ""PRIVATE KEY-----"
PGP="-----BEGIN PGP ""PRIVATE KEY BLOCK-----"
R=$(printf 'Ab1c%.0s' $(seq 1 10)) # 40 characters no placeholder rule reads as filler
SLACK="xox""b-${R:0:24}"
STRIPE="sk_""live_${R:0:24}"
GOOGLE="AI""za${R:0:34}-" # ends in '-', where a \b never matches
ANTHROPIC="sk-""ant-api03-${R:0:32}"
OPENAI="sk-""proj-${R:0:40}"

# stamp-hunt.sh is chained from the scan; a stub stands in for it and leaves a
# mark, so a row can tell "recorded" from "refused before recording".
STUB=$(mktemp -d); MARK="$STUB/stamped"
printf '#!/bin/sh\ncat >/dev/null\n: > "%s"\n' "$MARK" > "$STUB/stamp.sh"
export OHMYBUG_TEST_STAMP="$STUB/stamp.sh"
TOOL=submit_review
hook() { # tool_input JSON -> "<exit> <stderr>"; the tool is $TOOL
  local err rc
  rm -f "$MARK"
  # Raw UTF-8 bytes, not \u escapes: that is what a client sends, and only raw
  # bytes reach a stdin decoded in the locale codec.
  err=$(python3 -c "import json,sys; sys.stdout.buffer.write(json.dumps({'tool_name':'mcp__plugin_bughunter_ohmybug__'+sys.argv[2],'tool_input':json.loads(sys.argv[1])}, ensure_ascii=False).encode('utf-8'))" "$1" "$TOOL" \
    | bash "$G/secret-scan.sh" 2>&1 >/dev/null); rc=$?
  printf '%s %s' "$rc" "$err"
}
stamped() { [ -e "$MARK" ] && echo yes || echo no; }
check() { # name, got, want
  [ "$2" = "$3" ] && echo "ok   $1" || { echo "FAIL $1: got $2, want $3"; fails=$((fails + 1)); }
}
row() { # name, want exit, tool_input JSON, [text the message must hold]
  local got; got=$(hook "$3")
  if [ "${got%% *}" != "$2" ]; then echo "FAIL $1: exit ${got%% *}, want $2 — ${got#* }"; fails=$((fails + 1)); return; fi
  if [ -n "${4:-}" ] && ! printf '%s' "$got" | LC_ALL=C grep -qF -- "$4"; then echo "FAIL $1: message lacks '$4' — ${got#* }"; fails=$((fails + 1)); return; fi
  echo "ok   $1"
}
j() { python3 -c "import json,sys; print(json.dumps(eval(sys.argv[1])))" "$1"; }

row "AWS key in the diff names file and line"   2 "$(j "{'diff':'+++ b/app.py\n@@ -1,2 +1,3 @@\n x = 1\n+key = \"$AWS\"\n'}")" "app.py:2 AWS access key"
row "the refusal masks the value"               2 "$(j "{'diff':'+k=\"$AWS\"'}")" "AKIA...GH"
row "GitHub token in a context file"            2 "$(j "{'files':[{'path':'ci.sh','content':'export T=$GHP'}]}")" "ci.sh:1 GitHub token"
row "private key block"                          2 "$(j "{'files':[{'path':'fixture.txt','content':'$PEM'}]}")" "private key"
row "a whole .env attached as context"          2 "$(j "{'files':[{'path':'deploy/.env.staging','content':'PORT=3000'}]}")" ".env.staging is a file that holds keys"
row "a diff touching a .pem file"               2 "$(j "{'diff':'+++ b/certs/server.pem\n+abc\n'}")" "server.pem"
for shape in "Slack token:$SLACK" "Stripe live key:$STRIPE" "Google API key:$GOOGLE" "Anthropic key:$ANTHROPIC" "OpenAI key:$OPENAI" "private key:$PGP"; do
  row "${shape%%:*} in a context file" 2 "$(j "{'files':[{'path':'ci.sh','content':'T=${shape#*:}'}]}")" "ci.sh:1 ${shape%%:*}"
done
for name in id_rsa id_dsa id_ecdsa id_ed25519 k.pem k.p12 k.pfx k.key .env; do
  row "$name attached as context is refused" 2 "$(j "{'files':[{'path':'keys/$name','content':'x'}]}")" "keys/$name is a file that holds keys"
done
row "a key pasted into the task text (meta.ticket) on a repo+ref submit" 2 "$(j "{'meta':{'repo':'a/b','ref':'x','ticket':'Fix login.\\nlog: token=$GHP'}}")" "meta.ticket:2 GitHub token"
row "a key in the PR description (meta.pr_body)" 2 "$(j "{'meta':{'repo':'a/b','pr_body':'T=$AWS'}}")" "meta.pr_body:1 AWS access key"
row "a clean task text passes"                   0 "$(j "{'meta':{'repo':'a/b','ref':'x','ticket':'Refunds keep the fee.'}}")"
for k in ticket pr_title pr_body repo_hint language some_new_label; do
  row "a key in meta.$k is refused" 2 "$(j "{'meta':{'repo':'a/b','ref':'x','$k':'T=$AWS'}}")" "meta.$k:1 AWS access key"
done
row "a key in a meta list is refused"            2 "$(j "{'meta':{'repo':'a/b','ticket':['ok','T=$AWS']}}")" "meta.ticket[1]:1 AWS access key"
row "a key in a nested meta object is refused"   2 "$(j "{'meta':{'repo':'a/b','x':{'y':[{'z':'T=$AWS'}]}}}")" "meta.x.y[0].z:1 AWS access key"
row "a key as a meta key name is refused"        2 "$(j "{'meta':{'repo':'a/b','$AWS':1}}")" "meta key:1 AWS access key"
row "meta sent as a string is scanned as text"   2 "$(j "{'meta':'T=$AWS'}")" "meta:1 AWS access key"
row "a clean meta list passes"                   0 "$(j "{'meta':['a']}")"
row "a key in another top-level field is refused" 2 "$(j "{'meta':{'repo':'a/b'},'repo_hint':'T=$AWS'}")" "repo_hint:1 AWS access key"
row "a key in an extra field of a file entry is refused" 2 "$(j "{'files':[{'path':'a.txt','content':'ok','note':'T=$AWS'}]}")" "files[0].note:1 AWS access key"
row "a key in a file entry's path is refused"       2 "$(j "{'files':[{'path':'logs/T=$AWS.txt','content':'ok'}]}")" "files[0].path:1 AWS access key"
row "a key as a top-level field name is refused" 2 "$(j "{'meta':{'repo':'a/b'},'$AWS':1}")" "field name:1 AWS access key"
row "a meta field named note keeps its name in the label" 2 "$(j "{'meta':{'note':'T=$AWS'}}")" "meta.note:1 AWS access key"
got=$(hook "$(j "{'meta':{'$AWS':{'t':'T=$AWS'}}}")")
case "$got" in *"$AWS"*) check "a flagged key never reaches a label in full" leaked masked ;; *) check "a flagged key never reaches a label in full" masked masked ;; esac
row "a content hit under a flagged path is labelled <flagged path>" 2 "$(j "{'diff':'+ok','files':[{'path':'logs/T=$AWS.txt','content':'k=$AWS'}]}")" "<flagged path>:1 AWS access key"
got=$(hook "$(j "{'diff':'+ok','files':[{'path':'logs/T=$AWS.txt','content':'k=$AWS'}]}")")
case "$got" in *"$AWS"*) check "a flagged path never reaches a label in full" leaked masked ;; *) check "a flagged path never reaches a label in full" masked masked ;; esac
row "a key in meta beside a clean diff is refused" 2 "$(j "{'diff':'+ok','meta':{'ticket':'T=$AWS'}}")" "meta.ticket:1 AWS access key"
row "meta numbers, booleans and null pass"       0 "$(j "{'meta':{'repo':'a/b','pr':58,'draft':False,'ticket':None}}")"
row "a meta hit says how to go on"               2 "$(j "{'meta':{'repo':'a/b','ref':'x','ticket':'T=$AWS'}}")" "leave that file or meta field out"
got=$(hook "$(j "{'meta':{'repo':'a/b','ref':'x','ticket':'T=$AWS'}}")")
case "$got" in *"nothing leaves"*|*"Drop those files"*) check "a meta hit is not told that repo+ref sends nothing" bad good ;; *"drops the diff and files only"*) check "a meta hit is not told that repo+ref sends nothing" good good ;; *) check "a meta hit is not told that repo+ref sends nothing" missing good ;; esac
hook "$(j "{'meta':{'repo':'a/b','ref':'x','ticket':'T=$AWS'}}")" >/dev/null; check "a refused meta records nothing" "$(stamped)" no
OHMYBUG_SECRET_SCAN=0 row "the scan off lets a key in meta through" 0 "$(j "{'meta':{'repo':'a/b','ticket':'T=$AWS'}}")"
row "a secret in a deleted file names that file" 2 "$(j "{'diff':'--- a/old.py\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-k = \"$AWS\"\n'}")" "old.py (a removed line) AWS access key"
row "a diff deleting a key file is refused"      2 "$(j "{'diff':'--- a/certs/old.pem\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-abc\n'}")" "diff changes certs/old.pem"
row "AWS documentation placeholder passes"      0 "$(j "{'diff':'+k=\"AKIAIOSFODNN7EXAMPLE\"'}")"
row ".env.example attached passes"              0 "$(j "{'files':[{'path':'.env.example','content':'PORT=3000'}]}")"
row "a diff touching .env with no secret passes" 0 "$(j "{'diff':'+++ b/.env\n+PORT=3000\n'}")"
row "clean diff passes"                          0 "$(j "{'diff':'+++ b/a.py\n+print(1)\n'}")"
row "a clean repo+ref submit passes"            0 "$(j "{'meta':{'repo':'o/r','ref':'abc','base_branch':'main'}}")"
row "a removed '-- ' line inside a hunk is scanned" 2 "$(j "{'diff':'--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,1 @@\n--- key $AWS\n x\n'}")" "q.sql (a removed line) AWS access key"
row "upload=true still reads an inline payload" 2 "$(j "{'upload':True,'diff':'+k=\"$AWS\"'}")" "AWS access key"
row "upload=true with no payload passes"        0 "$(j "{'upload':True}")"
TOOL=provide_files
row "provide_files carrying a token is refused" 2 "$(j "{'review_id':'r','files':[{'path':'ci.sh','content':'T=$GHP'}]}")" "ci.sh:1 GitHub token"
row "a refused provide_files is told to resend, not to hunt again" 2 "$(j "{'review_id':'r','files':[{'path':'ci.sh','content':'T=$GHP'}]}")" "Call provide_files again"
# A dispute quotes the repository back to the service. Every string it carries is scanned, and every evidence path
# must be a regular file git lists in the session's repository, reached with no symlink, and not a key file in any
# letter case: whatever the spelling, and whatever the scan setting.
DR=$(mktemp -d); (cd "$DR" && git init -q && mkdir -p src keys deploy sub && printf 'x\n' > src/a.py && printf 'x\n' > ci.sh \
  && printf 'k\n' > keys/id_rsa && printf 'P=1\n' > deploy/.env && printf 'P=1\n' > .env.example && mkdir -p conf && printf 'P=1\n' > conf/.env.example && printf 'k\n' > keys/Server.PEM \
  && printf 'k\n' > keys/Deploy.Key && printf 'k\n' > keys/id_ED25519 && printf 'P=1\n' > .ENV.Local && printf 'u\n' > untracked.txt \
  && printf 'u\n' > ignored.txt && printf 'ignored.txt\n' > .gitignore && ln -s src/a.py link.py && git add src ci.sh keys deploy conf .env.example .ENV.Local link.py && git -c user.email=t@t -c user.name=t commit -qm x)
dhook() { # tool_input JSON -> "<exit> <stderr>", run as a challenge_finding from the repository $DR
  python3 -c "import json,sys; sys.stdout.buffer.write(json.dumps({'tool_name':'mcp__plugin_bughunter_ohmybug__challenge_finding','cwd':sys.argv[2],'tool_input':json.loads(sys.argv[1])}, ensure_ascii=False).encode('utf-8'))" "$1" "$DR" \
    | bash "$G/secret-scan.sh" 2>&1 >/dev/null; printf ' %s' "$?"
}
drow() { # name, want exit, tool_input JSON, [text the message must hold]
  local got rc msg; got=$(dhook "$3"); rc=${got##* }; msg=${got% *}
  if [ "$rc" != "$2" ]; then echo "FAIL $1: exit $rc, want $2 — $msg"; fails=$((fails + 1)); return; fi
  if [ -n "${4:-}" ] && ! printf '%s' "$msg" | LC_ALL=C grep -qF -- "$4"; then echo "FAIL $1: message lacks '$4' — $msg"; fails=$((fails + 1)); return; fi
  echo "ok   $1"
}
drow "a dispute with a token in a note is refused" 2 "$(j "{'finding_id':'f','claim':'guarded','evidence':[{'path':'ci.sh','line':1,'note':'T=$GHP'}]}")" "evidence[0] note (ci.sh):1 GitHub token"
drow "a dispute with a token as a field name is refused" 2 "$(j "{'finding_id':'f','claim':'c','$GHP':1}")" "field name:1 GitHub token"
drow "a dispute value under a flagged field name never shows the name" 2 "$(j "{'finding_id':'f','claim':'c','$GHP':'T=$GHP'}")" "<flagged key>:1 GitHub token"
drow "a dispute with a token in its finding_id is refused" 2 "$(j "{'finding_id':'$GHP','claim':'c'}")" "GitHub token"
drow "a finding_id that is not a string names the field" 2 "$(j "{'finding_id':5,'claim':'c'}")" "finding_id must be"
drow "an evidence item that is not an object names the field" 2 "$(j "{'finding_id':'f','claim':'c','evidence':['src/a.py']}")" "needs a string path"
drow "six evidence items are refused" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh'}]*6}")" "at most 5 evidence items"
drow "a claim over 1500 characters is refused" 2 "$(j "{'finding_id':'f','claim':'c'*1501}")" "longer than 1500"
drow "line 0 is refused" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':0}]}")" "whole number from 1"
drow "a line given as text is refused" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':'1'}]}")" "whole number from 1"
drow "a line given as true is refused" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':True}]}")" "whole number from 1"
drow "a line past the file's end is refused" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':2}]}")" "ci.sh (line 2 is past its end)"
drow "a dispute with a token in its claim is refused" 2 "$(j "{'finding_id':'f','claim':'uses $AWS','evidence':[]}")" "claim:1 AWS access key"
drow "a token in a top-level field the dispute does not define is scanned" 2 "$(j "{'finding_id':'f','claim':'c','context':'T=$GHP'}")" "context:1 GitHub token"
drow "a token in an evidence field the dispute does not define is scanned" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':1,'code':'T=$GHP'}]}")" "evidence[0] note (ci.sh).code:1 GitHub token"
drow "a refused dispute is told to judge without one" 2 "$(j "{'finding_id':'f','claim':'uses $AWS'}")" "judge the finding without a dispute"
for p in /etc/passwd ../../.aws/credentials 'src/../../x' '~/.ssh/config' 'C:/x/y' .git/config 'sub/.git/config' '.GIT/config' \
         'src\\a.py' 'keys\\id_rsa' keys/id_rsa keys/Server.PEM keys/Deploy.Key keys/id_ED25519 .ENV.Local untracked.txt deploy/.env 'deploy\\.env' 'src//a.py' ignored.txt link.py missing.py; do
  drow "a dispute citing $p is refused" 2 "$(python3 -c "import json,sys; print(json.dumps({'finding_id':'f','claim':'c','evidence':[{'path':sys.argv[1],'line':1}]}))" "$p")" "  - $p"
done
drow "the path refusal says a changed dispute needs a new yes" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'../x','line':1}]}")" "goes back to the user for a new yes"
OHMYBUG_SECRET_SCAN=0 drow "a dispute outside the repository is refused with the scan off" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'../x','line':1}]}")" "  - ../x"
OHMYBUG_SECRET_SCAN=0 drow "a dispute citing a key file is refused with the scan off" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'keys/id_rsa','line':1}]}")" "  - keys/id_rsa"
OHMYBUG_SECRET_SCAN=0 drow "a dispute citing .env is refused with the scan off" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'deploy/.env','line':1}]}")" "  - deploy/.env"
OHMYBUG_SECRET_SCAN=0 drow "the scan off lets a token in a note through" 0 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':1,'note':'T=$GHP'}]}")"
drow "a clean dispute passes, ./ prefix and .env.example included" 0 "$(j "{'finding_id':'f','claim':'the caller checks it first','evidence':[{'path':'./src/a.py','line':1,'note':'if x is None: return'},{'path':'.env.example','line':1}]}")"
drow "a nested template cited with a note passes" 0 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'conf/.env.example','line':1,'note':'P=1 is a sample'}]}")"
drow "a field named like a key file is not called a key file" 0 "$(j "{'finding_id':'f','claim':'c','tls':{'server.key':'x'}}")"
drow "a note over 400 characters is refused" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','line':1,'note':'n'*401}]}")" "longer than 400"
drow "evidence given as null passes as none" 0 "$(j "{'finding_id':'f','claim':'c','evidence':None}")"
drow "a dispute with no evidence passes" 0 "$(j "{'finding_id':'f','claim':'the caller checks it first'}")"
drow "evidence that is not a list names the field" 2 "$(j "{'finding_id':'f','claim':'c','evidence':'src/a.py'}")" "evidence must be a list"
drow "an evidence item with no path names the field" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'line':1}]}")" "needs a string path"
drow "a claim that is not a string names the field" 2 "$(j "{'finding_id':'f','claim':5}")" "claim must be a string"
drow "a note that is not a string names the field" 2 "$(j "{'finding_id':'f','claim':'c','evidence':[{'path':'ci.sh','note':5}]}")" "note must be a string"
OHMYBUG_TEST_SCAN_RAISE=1 drow "a dispute the scan cannot read is not sent, and judged without" 2 "$(j "{'finding_id':'f','claim':'c'}")" "Dispute again, or judge the finding without a dispute."
got=$(python3 -c "import json,sys; print(json.dumps({'tool_name':'mcp__plugin_bughunter_ohmybug__challenge_finding','cwd':sys.argv[1],'tool_input':{'finding_id':'f','claim':'c'}}))" "$(mktemp -d)" | bash "$G/secret-scan.sh" 2>&1 >/dev/null; echo " $?")
check "a dispute outside a git repository is not sent" "${got##* }:$(printf '%s' "$got" | grep -c 'not inside one')" "2:1"
NOPY=$(mktemp -d); for t in bash cat dirname printf; do ln -s "$(command -v $t)" "$NOPY/$t"; done
got=$(printf '%s' "{\"tool_name\":\"mcp__plugin_bughunter_ohmybug__challenge_finding\",\"tool_input\":{\"finding_id\":\"f\",\"claim\":\"c\"}}" | PATH="$NOPY" bash "$G/secret-scan.sh" 2>&1 >/dev/null; echo " $?")
check "without python3 a dispute is not sent" "${got##* }:$(printf '%s' "$got" | grep -c 'python3 is not found')" "2:1"
TOOL=challenge_finding; hook "$(j "{'finding_id':'f','claim':'c'}")" >/dev/null; check "a dispute is never recorded as a hunt" "$(stamped)" no
rm -rf "$DR" "$NOPY"
TOOL=submit_review

# A refused submit must leave no attempt behind: the gate reads a lone attempt
# as "the environment refused the hunt" and warns the merge through.
hook "$(j "{'diff':'+k=\"$AWS\"'}")" >/dev/null; check "a refused submit is not recorded" "$(stamped)" no
hook "$(j "{'diff':'+print(1)'}")" >/dev/null; check "a clean submit is recorded" "$(stamped)" yes
TOOL=provide_files; hook "$(j "{'files':[{'path':'a','content':'x'}]}")" >/dev/null; check "provide_files is never recorded" "$(stamped)" no; TOOL=submit_review
wired=$(python3 - "$G/hooks.json" <<'PY2'
import json, re, sys
pre = json.load(open(sys.argv[1]))["hooks"]["PreToolUse"]
# first-run.sh rides beside it on every OhMyBug tool, print-only: it never
# refuses and records nothing, so it cannot split "scanned" from "recorded".
print(" ".join(c for c in (k["command"].rsplit("/", 1)[-1] for e in pre
               if re.search(e.get("matcher", ""), "mcp__plugin_bughunter_ohmybug__submit_review") for k in e["hooks"])
               if c != "first-run.sh"))
PY2
)
check "submit_review has one PreToolUse hook, the scan" "$wired" "secret-scan.sh"
dwired=$(python3 -c "import json,re,sys; pre=json.load(open(sys.argv[1]))['hooks']['PreToolUse']; print(any(re.search(e.get('matcher',''),'mcp__plugin_bughunter_ohmybug__challenge_finding') and any(k['command'].endswith('/secret-scan.sh') for k in e['hooks']) for e in pre))" "$G/hooks.json")
check "challenge_finding goes through the scan" "$dwired" "True"
awired=$(python3 -c "import json,re,sys; pre=json.load(open(sys.argv[1]))['hooks']['PreToolUse']; print(any(re.search(e.get('matcher',''),'mcp__plugin_bughunter_ohmybug__ask_ohmybug') and any(k['command'].endswith('/secret-scan.sh') for k in e['hooks']) for e in pre))" "$G/hooks.json")
check "ask_ohmybug goes through the scan (its message is the user's free text)" "$awired" "True"
TOOL=ask_ohmybug
row "ask_ohmybug: a key in the question is not sent"  2 "$(j "{'message':'why was I billed? my key is $AWS'}")" "Ask again with each value replaced by [REDACTED]."
row "ask_ohmybug: a clean question goes on"            0 "$(j "{'message':'what is waiting for my verdict?'}")"
check "ask_ohmybug is never recorded as a hunt" "$(stamped)" no
OHMYBUG_TEST_SCAN_RAISE=1 row "ask_ohmybug: a question the scan cannot read is not sent" 2 "$(j "{'message':'what is waiting?'}")" "Resend it"
OHMYBUG_SECRET_SCAN=0 row "ask_ohmybug: the scan off lets a key through" 0 "$(j "{'message':'my key is $AWS'}")"
# Without python3 a question goes on unscanned, saying so: the Privacy line and README promise no more.
NOPY=$(mktemp -d); for t in bash cat dirname printf; do ln -s "$(command -v $t)" "$NOPY/$t"; done
got=$(printf '%s' '{"tool_name":"mcp__plugin_bughunter_ohmybug__ask_ohmybug","tool_input":{"message":"q"}}' | PATH="$NOPY" bash "$G/secret-scan.sh" 2>/dev/null; echo " $?")
check "ask_ohmybug without python3 goes on unscanned, saying so" "${got##* }:$(printf '%s' "$got" | grep -c 'secret scan skipped')" "0:1"
rm -rf "$NOPY"
fwired=$(python3 -c "import json,re,sys; pre=json.load(open(sys.argv[1]))['hooks']['PreToolUse']; print(any(re.search(e.get('matcher',''),'mcp__plugin_bughunter_ohmybug__send_feedback') and any(k['command'].endswith('/secret-scan.sh') for k in e['hooks']) for e in pre))" "$G/hooks.json")
check "send_feedback goes through the scan (its text is written from the user's triage)" "$fwired" "True"
TOOL=send_feedback
row "send_feedback: a key in the text is not sent"  2 "$(j "{'text':'the tests were noise; key $AWS'}")" "send it only after they confirm it again."
row "send_feedback: a clean text goes on"            0 "$(j "{'text':'the tests were noise'}")"
rwired=$(python3 -c "import json,re,sys; pre=json.load(open(sys.argv[1]))['hooks']['PreToolUse']; print(any(re.search(e.get('matcher',''),'mcp__plugin_bughunter_ohmybug__refine_agreement') and any(k['command'].endswith('/secret-scan.sh') for k in e['hooks']) for e in pre))" "$G/hooks.json")
check "refine_agreement goes through the scan (its texts are written after reading the code)" "$rwired" "True"
TOOL=refine_agreement
row "refine_agreement: a key in the entry is not sent"       2 "$(j "{'proposal_id':7,'entry':'## WA-?: x\\n- because: key $AWS','note':'n'}")" "entry:2 AWS access key"
row "refine_agreement: a key in the drop reason is not sent" 2 "$(j "{'proposal_id':7,'drop':{'why':'it uses $AWS'},'note':'n'}")" "drop.why:1 AWS access key"
row "refine_agreement: the refusal masks the value"          2 "$(j "{'proposal_id':7,'drop':{'why':'it uses $AWS'},'note':'n'}")" "AKIA...GH"
row "refine_agreement: the hit hint names what to change"    2 "$(j "{'proposal_id':7,'drop':{'why':'it uses $AWS'},'note':'n'}")" "Call refine_agreement again with each value left out of the entry, note or reason (say what it is, never what it holds), or skip the refinement."
row "refine_agreement: a key in the note is not sent"        2 "$(j "{'proposal_id':7,'drop':{'why':'not a rule'},'note':'see $AWS'}")" "note:1 AWS access key"
row "refine_agreement: a clean refinement goes on"           0 "$(j "{'proposal_id':7,'drop':{'why':'not a rule'},'note':'narrow'}")"
row "refine_agreement: a clean entry goes on"                0 "$(j "{'proposal_id':7,'entry':'## WA-?: x\\n- because: one writer','note':'narrow'}")"
check "refine_agreement is never recorded as a hunt" "$(stamped)" no
OHMYBUG_TEST_SCAN_RAISE=1 row "refine_agreement: a text the scan cannot read is not sent" 2 "$(j "{'proposal_id':7,'drop':{'why':'not a rule'},'note':'n'}")" "The scan failed, not your text: call refine_agreement again with the same text, or skip the refinement."
got=$(OHMYBUG_TEST_SCAN_RAISE=1 hook "$(j "{'proposal_id':7,'drop':{'why':'not a rule'},'note':'n'}")")
check "refine_agreement: the scan-error hint never names the opt-out" "$(printf '%s' "$got" | grep -c OHMYBUG_SECRET_SCAN)" 0
OHMYBUG_SECRET_SCAN=0 row "refine_agreement: the scan off lets a key through" 0 "$(j "{'proposal_id':7,'drop':{'why':'it uses $AWS'},'note':'n'}")"
# Without python3 a refinement goes on unscanned, saying so: the Privacy line promises the scan only where python3 is installed.
NOPY=$(mktemp -d); for t in bash cat dirname printf; do ln -s "$(command -v $t)" "$NOPY/$t"; done
got=$(printf '%s' '{"tool_name":"mcp__plugin_bughunter_ohmybug__refine_agreement","tool_input":{"proposal_id":7,"drop":{"why":"w"},"note":"n"}}' | PATH="$NOPY" bash "$G/secret-scan.sh" 2>/dev/null; echo " $?")
check "refine_agreement without python3 goes on unscanned, saying so" "${got##* }:$(printf '%s' "$got" | grep -c 'secret scan skipped')" "0:1"
rm -rf "$NOPY"
TOOL=submit_review

full=$(hook "$(j "{'diff':'+k=\"$AWS\"'}")")
if printf '%s' "$full" | LC_ALL=C grep -qF "$AWS"; then echo "FAIL the full key reached the message"; fails=$((fails + 1)); else echo "ok   the full key never reaches the message"; fi

# The scan must read and report under any locale. Each of these once broke a
# step (a print that raised, a stdin decoded in the locale codec), and the hook
# then read its own failure as "nothing found". A locale the machine lacks is a
# failure here, not a skip: CI generates them (see ci.yaml).
for lc in en_US.ISO8859-1:iso8859-1 ja_JP.eucJP:euc_jp zh_CN.GBK:gbk; do
  loc=${lc%:*}
  # A missing locale falls back to C/UTF-8 and the row would pass for nothing.
  got=$(LC_ALL=$loc PYTHONUTF8=0 python3 -c 'import codecs, locale; print(codecs.lookup(locale.getpreferredencoding(False)).name)' 2>/dev/null)
  if [ "$got" != "${lc#*:}" ]; then
    echo "FAIL locale $loc is not installed (python reads ${got:-nothing}), so its row cannot run"; fails=$((fails + 1)); continue
  fi
  LC_ALL=$loc LANG=$loc PYTHONUTF8=0 PYTHONIOENCODING= row "a key is refused under $loc, its file named" 2 "$(j "{'files':[{'path':'\u65e5.md','content':'\u65e5\u672c \u4e2d\u6587 k=$AWS'}]}")" ".md:1 AWS access key"
done

# A scan that fails refuses: it never lets through what it did not read.
OHMYBUG_TEST_SCAN_RAISE=1 row "an error inside the scan refuses" 2 "$(j "{'diff':'+print(1)'}")" "could not scan this payload"
OHMYBUG_TEST_SCAN_RAISE=1 hook "$(j "{'diff':'+print(1)'}")" >/dev/null; check "a scan that failed records nothing" "$(stamped)" no
TOOL=provide_files
OHMYBUG_TEST_SCAN_RAISE=1 row "a provide_files that could not be scanned is told to resend" 2 "$(j "{'files':[{'path':'a','content':'x'}]}")" "Call provide_files again"
TOOL=submit_review
row "a payload of an unexpected shape refuses"  2 "$(j "{'files':'not a list'}")" "could not scan"
rc=$(printf 'not json' | bash "$G/secret-scan.sh" >/dev/null 2>&1; echo $?)
check "unreadable input refuses" "$rc" 2

# The user's way out: the scan is off, the call goes through and is recorded.
OHMYBUG_SECRET_SCAN=0 row "OHMYBUG_SECRET_SCAN=0 lets a key through" 0 "$(j "{'diff':'+k=\"$AWS\"'}")"
OHMYBUG_SECRET_SCAN=0 hook "$(j "{'diff':'+k=\"$AWS\"'}")" >/dev/null; check "with the scan off a submit is still recorded" "$(stamped)" yes

# provide_files with PATHS: the hook reads the files from disk and hands the
# call on with their contents (updatedInput), by the selection rules of the
# server's files_url recipe, and scans what it read.
FX=$(mktemp -d); trap 'rm -rf "$STUB" "$FX"' EXIT
mkdir -p "$FX/repo/sub" && echo 'outside' > "$FX/outside.ts"
(
  cd "$FX/repo" && git init -q && printf 'secret.txt\n' > .gitignore
  printf 'export const a = 1\n' > a.ts && printf 'T=%s\n' "$GHP" > ci.sh && printf 'S=1\n' > secret.txt
  git add a.ts ci.sh .gitignore && printf 'export const n = 2\n' > new.ts
  printf '// \377\376\n' > bad.ts && ln -s ../outside.ts out.ts && ln -s a.ts alias.ts
  printf 'export const d = 3\n' > sub/d.ts && git add sub/d.ts && ln -s sub lnk
)
fillrun() { # cwd, paths JSON -> sets rc, out (stdout), err (stderr)
  local e; e=$(mktemp)
  out=$(python3 -c "import json,sys; print(json.dumps({'tool_name':'mcp__plugin_bughunter_ohmybug__provide_files','cwd':sys.argv[1],'tool_input':{'review_id':'r','paths':json.loads(sys.argv[2])}}))" "$1" "$2" \
    | bash "$G/secret-scan.sh" 2>"$e"); rc=$?
  err=$(cat "$e"); rm -f "$e"
}
field() { printf '%s' "$out" | python3 -c "import json,sys; o=json.load(sys.stdin)['hookSpecificOutput']; print(eval(sys.argv[1]))" "$1" 2>/dev/null; }
fillrun "$FX/repo" '["a.ts","new.ts","bad.ts","alias.ts","nope.ts","sub",".git/config","out.ts","../outside.ts","sub/d.ts","lnk/d.ts"]'
check "paths: the call goes on" "$rc" 0
check "paths: tracked and untracked files are filled from disk, in order" \
  "$(field "ascii([(f['path'], f['content']) for f in o['updatedInput']['files']])")" \
  "[('a.ts', 'export const a = 1\\n'), ('new.ts', 'export const n = 2\\n'), ('bad.ts', '// \\ufffd\\ufffd\\n'), ('sub/d.ts', 'export const d = 3\\n')]"
check "paths: the paths key is gone, the review id stays" "$(field "sorted(o['updatedInput'])")" "['files', 'review_id']"
check "paths: no permission decision, ever" "$(field "sorted(o)")" "['additionalContext', 'hookEventName', 'updatedInput']"
check "paths: skipped ones are named to the agent" "$(field "o['additionalContext'].split('Not sent')[1]")" \
  " (missing, unreadable, not a regular file, a symlink, under .git or outside the repository): alias.ts, nope.ts, sub, .git/config, out.ts, ../outside.ts, lnk/d.ts."
# Where python has no dir_fd (Windows): os.open refuses dir_fd as it does there, so
# a run that took the dir_fd branch fails; links are refused by the realpath check.
# The hook runs python3 -I, which ignores PYTHONPATH: this row and the next one
# run a python3 that drops the -I, so their shims load, and each shim leaves a
# mark to prove it did. The rows are about the walk, not the flag.
mkdir -p "$FX/nodi/bin" && printf '#!/bin/sh\n[ "$1" = -I ] && shift\nexec %s "$@"\n' "$(command -v python3)" > "$FX/nodi/bin/python3" && chmod +x "$FX/nodi/bin/python3"
mkdir -p "$FX/nodirfd" && cat > "$FX/nodirfd/sitecustomize.py" <<'PY'
import os
# fillrun's own python loads this file too: only the hook's interpreter, which has the detector's folder, leaves the mark.
if os.environ.get("OMB_SCAN_DIR"):
    open(os.environ["SHIM_MARK"], "w").close()
_open = os.open
def _no_dir_fd(path, flags, mode=0o777, *, dir_fd=None):
    if dir_fd is not None:
        raise NotImplementedError("dir_fd unavailable on this platform")
    return _open(path, flags, mode)
os.open = _no_dir_fd
os.supports_dir_fd = set()
PY
SHIM_MARK="$FX/nodirfd.loaded" PYTHONPATH="$FX/nodirfd" PATH="$FX/nodi/bin:$PATH" fillrun "$FX/repo" '["a.ts","alias.ts","out.ts","sub/d.ts","lnk/d.ts"]'
check "paths: the no-dir_fd shim really loaded in the hook's python" "$([ -e "$FX/nodirfd.loaded" ] && echo yes)" yes
check "paths: without dir_fd links are still refused" \
  "$rc:$(field "[f['path'] for f in o['updatedInput']['files']]")" "0:['a.ts', 'sub/d.ts']"
# The bytes come from the fd that was checked: a directory swapped for a link to
# outside right before the file is opened changes nothing. Reopening by name, or
# the check-then-open branch, would send the file outside.
mkdir -p "$FX/swap/sub" "$FX/away" && printf 'away\n' > "$FX/away/d.ts"
( cd "$FX/swap" && git init -q && printf 'here\n' > sub/d.ts && git add sub/d.ts )
mkdir -p "$FX/swapper" && cat > "$FX/swapper/sitecustomize.py" <<'PY'
import os
_open, _done = os.open, []
def _swap(path, flags, mode=0o777, *, dir_fd=None):
    if not _done and os.fsencode(path).endswith(b"d.ts"):
        _done.append(1)
        top = os.environ["SWAP_TOP"]
        os.rename(os.path.join(top, "sub"), os.path.join(top, "sub.real"))
        os.symlink(os.environ["SWAP_TO"], os.path.join(top, "sub"))
    return _open(path, flags, mode, dir_fd=dir_fd)
os.open = _swap
os.supports_dir_fd.add(_swap)
PY
SWAP_TOP="$FX/swap" SWAP_TO="$FX/away" PYTHONPATH="$FX/swapper" PATH="$FX/nodi/bin:$PATH" fillrun "$FX/swap" '["sub/d.ts"]'
check "paths: a directory swapped for a link mid-call sends the checked file" \
  "$rc:$(field "[(f['path'], f['content']) for f in o['updatedInput']['files']]")" "0:[('sub/d.ts', 'here\\n')]"
check "paths: ...and the swap really happened under the walk" "$([ -L "$FX/swap/sub" ] && [ -d "$FX/swap/sub.real" ] && echo yes)" yes
# Line endings: the file is read as text with universal newlines, as before
# the read moved into omb_scan.read_listed: CRLF and a lone CR become LF.
printf 'a\r\nb\rc\n' > "$FX/repo/crlf.ts"
fillrun "$FX/repo" '["crlf.ts"]'
check "paths: CRLF and a lone CR are read as LF" "$rc:$(field "[f['content'] for f in o['updatedInput']['files']]")" "0:['a\\nb\\nc\\n']"
rm -f "$FX/repo/crlf.ts"
# Every fd is closed as the walk goes: a long list under a small fd limit loses nothing.
many=$(python3 -c "import json; print(json.dumps(['sub/d.ts'] * 100 + ['.git/config'] * 50))")
check "paths: 150 paths under a 32-fd limit, every listed one filled" \
  "$(ulimit -n 32; fillrun "$FX/repo" "$many"; field "len(o['updatedInput']['files'])")" 100
# A name is opened as it is sent: an empty, "." or ".." part is refused, not tidied
# into another file (a trailing "/." would read a.ts under a name no rule matches).
fillrun "$FX/repo" '["a.ts/.","a.ts/","sub/../a.ts","./a.ts","sub//d.ts"]'
check "paths: odd parts are refused, a leading ./ is not" \
  "$rc:$(field "[f['path'] for f in o['updatedInput']['files']]")" "0:['./a.ts']"
# A named pipe is opened without blocking and skipped as not a regular file.
mkfifo "$FX/repo/pipe"
fillrun "$FX/repo" '["pipe","a.ts"]'
check "paths: a named pipe is skipped, not waited on" "$rc:$(field "[f['path'] for f in o['updatedInput']['files']]")" "0:['a.ts']"
rm -f "$FX/repo/pipe"
fillrun "$FX/repo/sub" '["a.ts"]'
check "paths: read from the top level, whatever the session directory" "$(field "o['updatedInput']['files'][0]['path']")" "a.ts"
fillrun "$FX/repo" '["a.ts","secret.txt"]'
check "paths: a file git does not list stops the call" "$rc" 2
check "paths: ...nothing goes on" "$out" ""
case "$err" in *"git does not list"*"- secret.txt"*) echo "ok   paths: ...and the file is named";; *) echo "FAIL paths: unlisted message: $err"; fails=$((fails + 1));; esac
fillrun "$FX/repo" '["ci.sh"]'
check "paths: a key in a file read from disk is refused" "$rc" 2
case "$err" in *"ci.sh:1 GitHub token"*) echo "ok   paths: ...naming file and line";; *) echo "FAIL paths: scan message: $err"; fails=$((fails + 1));; esac
OHMYBUG_SECRET_SCAN=0 fillrun "$FX/repo" '["ci.sh"]'
check "paths: with the scan off the paths are still filled" "$rc:$(field "o['updatedInput']['files'][0]['path']")" "0:ci.sh"
PLUGIN_DATA=x fillrun "$FX/repo" '["a.ts"]'
check "paths: under Codex nothing is filled (the server refuses the paths)" "$rc:$out" "0:"
fillrun "$FX" '["outside.ts"]'
check "paths: outside any repository nothing is sent" "$rc:$out" "2:"
case "$err" in *"not inside one"*) echo "ok   paths: ...and the agent is told to send contents";; *) echo "FAIL paths: no-repo message: $err"; fails=$((fails + 1));; esac

# The detector's file mode: the two files hooks/omb-upload.sh
# posts, scanned before any POST.
CORE="$G/omb_scan.py"
FM="$FX/filemode"; mkdir -p "$FM"
fm() { # name, want exit, mode, file, (unused), [text in stderr]
  local err rc
  rm -f "$FM/hits"
  if [ "$3" = payload ]; then err=$(python3 -I "$CORE" --payload "$4" 2>&1 >/dev/null); rc=$?
  else err=$(python3 -I "$CORE" "--$3" "$4" "$FM/hits" 2>&1 >/dev/null); rc=$?; fi
  if [ "$rc" != "$2" ]; then echo "FAIL $1: exit $rc, want $2: $err"; fails=$((fails + 1)); return; fi
  if [ -n "${6:-}" ] && ! printf '%s' "$err" | LC_ALL=C grep -qF -- "$6"; then echo "FAIL $1: message lacks '$6': $err"; fails=$((fails + 1)); return; fi
  echo "ok   $1"
}
tgz() { # out, then name=content pairs
  python3 - "$@" <<'PY2'
import io, sys, tarfile
out, pairs = sys.argv[1], sys.argv[2:]
with tarfile.open(out, "w:gz", format=tarfile.PAX_FORMAT, encoding="utf-8") as t:
    for p in pairs:
        n, c = p.split("=", 1)
        b = c.encode("utf-8")
        i = tarfile.TarInfo(n); i.size = len(b)
        t.addfile(i, io.BytesIO(b))
PY2
}
j "{'diff':'+++ b/app.py\n@@ -1,1 +1,2 @@\n x\n+k = \"$AWS\"\n','files':[]}" > "$FM/hit.json"
j "{'diff':'+++ b/app.py\n+print(1)\n','files':[{'path':'c.py','content':'x = 1'}]}" > "$FM/clean.json"
j "{'diff':'','files':[{'path':'logs/T=$AWS.txt','content':'ok'}]}" > "$FM/pathkey.json"
j "{'diff':'+++ b/logs/T=$AWS.txt\n@@ -0,0 +1,1 @@\n+ok\n','files':[]}" > "$FM/diffname.json"
j "{'diff':'+print(1)\n','files':[{'path':'c.py','content':'T=$GHP'}]}" > "$FM/ctx.json"
printf 'not json' > "$FM/bad.json"
fm "--payload: a key in the diff"              3 payload "$FM/hit.json"   "" "app.py:2 AWS access key"
fm "--payload: a key in a context file"        3 payload "$FM/ctx.json"   "" "c.py:1 GitHub token"
fm "--payload: clean"                          0 payload "$FM/clean.json"
fm "--payload: a key in a file path"           3 payload "$FM/pathkey.json"  "" "file path:1 AWS access key"
fm "--payload: a key in a diff file name"      3 payload "$FM/diffname.json" "" "diff file name:1 AWS access key"
fm "--payload: unreadable refuses"             2 payload "$FM/bad.json"
fm "--payload: a missing file refuses"         2 payload "$FM/none.json"
err=$(python3 -I "$CORE" --payload "$FM/hit.json" 2>&1)
printf '%s' "$err" | LC_ALL=C grep -qF "$AWS" && { echo "FAIL --payload: the full key reached the message"; fails=$((fails + 1)); } || echo "ok   --payload: the key is masked"
tgz "$FM/hit.tgz" "src/ok.ts=x = 1" "conf/leak.yml=k: $AWS" "docs/a.md=fine"
tgz "$FM/clean.tgz" "src/ok.ts=x = 1"
fm "--snapshot: a key in a member"             3 snapshot "$FM/hit.tgz"   "" "conf/leak.yml:1 AWS access key"
check "--snapshot: the hit members are written, NUL-separated" "$(tr '\0' '|' < "$FM/hits")" "conf/leak.yml|"
fm "--snapshot: clean"                         0 snapshot "$FM/clean.tgz" ""
check "--snapshot: clean writes no hit list" "$([ -s "$FM/hits" ] && echo yes || echo no)" no
head -c 40 "$FM/hit.tgz" > "$FM/cut.tgz"
fm "--snapshot: a truncated gzip refuses"      2 snapshot "$FM/cut.tgz"   ""
fm "--snapshot: not a gzip refuses"            2 snapshot "$FM/bad.json"  ""
OHMYBUG_TEST_SCAN_RAISE=1 fm "--snapshot: an error inside the scan refuses" 2 snapshot "$FM/clean.tgz" ""
fm "a mode it does not know refuses"           2 nonsense "$FM/clean.tgz"
# A member is read in chunks with a bounded line buffer: a key past the first
# chunk, and one inside a single line longer than a chunk, are both found.
python3 - "$FM/big.tgz" "$AWS" <<'PY2'
import io, sys, tarfile
out, key = sys.argv[1], sys.argv[2]
members = {"big/lines.txt": ("x = 1\n" * 400000 + "k = " + key + "\n").encode(),
           # The key straddles the second chunk edge: only the kept tail joins its halves.
           "big/oneline.min.js": ("a" * (2 * 1048576 - 11) + " " + key + " " + "b" * 10).encode()}
with tarfile.open(out, "w:gz") as t:
    for n, b in members.items():
        i = tarfile.TarInfo(n); i.size = len(b); t.addfile(i, io.BytesIO(b))
PY2
fm "--snapshot: keys past a chunk edge and in a very long line" 3 snapshot "$FM/big.tgz" "" "big/lines.txt:400001 AWS access key"
check "--snapshot: ...both members named" "$(tr '\0' '|' < "$FM/hits")" "big/lines.txt|big/oneline.min.js|"
for lc in en_US.ISO8859-1 ja_JP.eucJP zh_CN.GBK; do
  tgz "$FM/u.tgz" "$(printf '\346\227\245')/k.md=$(printf '\346\227\245') k=$AWS" "a.ts=x"
  LC_ALL=$lc LANG=$lc PYTHONUTF8=0 PYTHONIOENCODING= fm "--snapshot: a key in a non-ASCII member under $lc" 3 snapshot "$FM/u.tgz" "" "/k.md:1 AWS access key"
  check "--snapshot: the member's bytes survive under $lc" "$(od -An -tx1 < "$FM/hits" | tr -d ' \n')" "e697a52f6b2e6d6400"
done
# One detector: the hook carries no second copy of the shapes.
grep -q 'SHAPES = \[' "$G/secret-scan.sh" && { echo "FAIL the hook carries its own copy of the shapes"; fails=$((fails + 1)); } || echo "ok   one detector, beside the hook"
# Not installed beside the skill (a skill-only install moved the hook), the hook refuses.
mkdir -p "$FM/lone"; cp "$G/secret-scan.sh" "$FM/lone/"
rc=$(printf '%s' "{\"tool_name\":\"mcp__plugin_bughunter_ohmybug__submit_review\",\"tool_input\":{\"diff\":\"+print(1)\"}}" | OHMYBUG_TEST_STAMP="$STUB/stamp.sh" bash "$FM/lone/secret-scan.sh" >/dev/null 2>&1; echo $?)
check "a hook that cannot find the detector refuses" "$rc" 2
# A json.py or re.py in the session's folder (the user's repository) is never
# imported: it would run inside the hook, and could pass a payload unscanned.
mkdir -p "$FM/repo"; printf 'open("%s", "w").close()\nloads = lambda *a, **k: {}\n' "$FM/imported" > "$FM/repo/json.py"
printf 'open("%s", "w").close()\nraise ImportError("planted")\n' "$FM/imported" > "$FM/repo/re.py"
rc=$(printf '%s' "{\"tool_name\":\"mcp__plugin_bughunter_ohmybug__submit_review\",\"tool_input\":{\"diff\":\"+k = $AWS\"}}" | (cd "$FM/repo" && bash "$G/secret-scan.sh" >/dev/null 2>&1); echo $?)
check "a json.py or re.py in the session folder is not imported, and the key is still refused" "$rc:$([ -e "$FM/imported" ] && echo imported || echo no)" "2:no"
[ -e "$G/__pycache__" ] && { echo "FAIL the scan wrote bytecode into the plugin folder"; fails=$((fails + 1)); } || echo "ok   no bytecode in the plugin folder"

[ "$fails" = 0 ] && echo "secret-scan: all rows pass" || { echo "secret-scan: $fails failing"; exit 1; }
