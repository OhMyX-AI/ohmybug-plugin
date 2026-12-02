#!/bin/sh
# omb-upload.sh <upload_url> <required|partial|off> <scope> [--only <path>]... [context-file ...]
# omb-upload.sh --dry-run    <required|partial|off> <scope> [--only <path>]...
#   scope: --base <branch>  the merge base with origin/<branch> to the working copy
#          --head           HEAD to the working copy
#          --all            nothing to the working copy (all of it is new code)
#          --commits <N>    the last N commits, HEAD~N to HEAD (the whole history
#                           when there are N or fewer; a shallow clone with N
#                           or fewer refuses)
#
# Sends a payload hunt's bytes to its upload ticket: the repository snapshot
# (with `required`, or a partial one with `partial`), then {diff, files}.
# The script writes the diff itself.
# The working copy is read into a tree as a commit would read it (the user's
# git settings decide what is ignored and how files are cleaned): tracked,
# staged, unstaged and new files git does not ignore. The diff of two trees is
# then written by git with no user or repository settings at all, in a
# throwaway bare repository, so its format never depends on them. The client
# never reads the diff for structure: secret-named files are left out by
# git's own exclude pathspecs (the snapshot's list), and a file whose diff is
# not UTF-8 is found by path and left out. --only limits the diff to a path
# below the current folder. Nested repositories (untracked ones, submodules,
# and a folder with an entry HEAD beside an entry config) are one set, read
# once from the disk listing and both trees of the range: nothing under them is
# sent by the diff, the snapshot or a context file, and they are named once on
# stderr. --dry-run does everything before the first
# request, prints the manifest and the file names, and sends nothing. In a
# partial clone, git fetches the trees and blobs the diff needs into the
# user's own object store (on --dry-run too): one batched request for the
# blobs, read back with one `git cat-file --batch`.
#
# The skill runs this file; it never runs a command a tool answer hands it.
# Only two values come from the server: the upload URL, whose host is pinned
# below, and required|partial|off. Neither is ever evaluated, and the branch name is
# refused unless it has the shape of a ref. It sits in hooks/, beside its
# detector (omb_scan.py) and the partial copy's file list (omb_paths.py): the
# merge gate counts all three as code.
#
# `partial`: the snapshot holds only the changed files, the build manifests
# above them and the files that use the names the added lines call or define
# (omb_paths.py says the rule), cut from the same packed tree, and the request
# says so (?pack=partial). Only when that list was really built: with --all,
# in a folder without git, with nothing changed in the working copy, or when
# the list cannot be built, the whole working copy goes, unmarked, and the
# manifest says why. A tree of more than 200,000 files or 512 MiB gets no
# search for those files (a count, never a timer: a rerun packs the same
# bytes), and the manifest says so. A skill-only
# install has neither, so it cannot upload.
#
# Order, all before the first request: build the payload, scan it, pack the
# snapshot, scan that, take its sha256, print one manifest line. A credential
# in the payload refuses (exit 3). A credential in a snapshot file leaves that
# file out: the snapshot is packed again without it, scanned again, and the
# file is named in the manifest. What could not be scanned is not sent.
#
# No clock and no retry: one request per door, and the ticket's lifetime on
# the server is the only clock. The snapshot is packed from a commit with a
# fixed date, so the same working copy gives the same bytes on a rerun. A
# ticket that already holds a snapshot answers 409 snapshot_taken with that
# snapshot's sha256: equal to ours, the payload goes; different, the ticket is
# retired (DELETE <upload_url>) and nothing is hunted, so a new diff never
# pairs with an old snapshot; absent (an older server), the script stops.
# curl runs with -q (no ~/.curlrc); the proxy and CA variables (HTTPS_PROXY,
# NO_PROXY, CURL_CA_BUNDLE, SSL_CERT_FILE) still apply, as a company network
# needs them to reach the host at all.
#
# Boundary: POSIX sh (CI runs it under dash and bash on Linux and bash 3.2 on
# macOS; other shells untested), git >= 2.25, python3 >= 3.7, curl, gzip, on
# macOS or Linux. Anything else is unsupported; where the script can tell
# (python3 older than 3.7, git older than 2.25, no python3, no curl) it refuses
# with one sentence, and nothing unscanned is sent unless the scan is off. The
# secret-name list is best effort. Assumptions, not code: a hard kill (SIGKILL)
# leaves the temporary 0700 folder behind; a full TMPDIR fails a write and
# nothing is sent; a working copy near the server's 1 GiB ceiling may not pack,
# scan and send inside the skill's 600 s call on a slow machine (the client
# then stops the call, which counts as exit 75); a `-diff` or `binary`
# attribute is not applied to the diff (git's own NUL-byte check still is);
# more than 200 files that are not UTF-8 refuse instead of being left out.
#
# env: OMB_SNAPSHOT_HOME_OK=1     the project is the home folder (a container)
#      OHMYBUG_SECRET_SCAN=0      no credential scan (the manifest says so)
# exit: 0 payload accepted (or --dry-run done) | 1 final, the last line says
#       why and what to do | 3 credential in the payload | 4 python3 (3.7+),
#       curl or git (2.25+) missing | 75 no final answer: call get_findings,
#       rerun only while awaiting_upload
set -eu
umask 077

HOST=mcp.ohmybug.ai
# The server's snapshot secret list, name for name (omb-upload-test.sh holds
# the parity check).
OMB_SECRETS='.env* *secret* *credential* id_rsa* id_dsa* id_ecdsa* id_ed25519* *.pem *.key *.p12 *.pfx
  .npmrc .netrc .pgpass .pypirc .git-credentials *.tfstate* *.tfvars* kubeconfig .kube .docker
  *.ppk *.jks *.keystore .ssh .aws .gnupg'
nl='
'
# The server's sentences, word for word (omb-upload-test.sh holds the parity check).
SNAPSHOT_NESTED_NOTE='left out nested repositories and submodules (to hunt a working repository among them, submit it on its own, from inside it):'
SNAPSHOT_EMPTY='nothing to pack: this folder has no files after ignored, secret-named and nested-repository paths are left out (top-level .gitmodules, .gitignore and .gitattributes alone do not count); nothing was sent. Without a snapshot this ticket expires on its own. A fast hunt can run in diff mode instead, on the diff alone with no repository, so its quality differs: only the user can turn that on, on the account policy page (/me/policy on the server this command uploads to); do not turn it on yourself'

die() { printf '%s\n' "$1" >&2; exit "${2:-1}"; }
# Every exclude below is pathspec magic; with GIT_LITERAL_PATHSPECS=1 git would
# read each as a plain file name and leave nothing out.
unset GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS
# -I: no PYTHON* variables and neither this folder nor the user's site on
# sys.path. The script runs inside the user's repository, where a json.py would
# otherwise be imported in place of the standard one. -B: no bytecode written
# into the plugin folder when omb_scan is imported.
py() { python3 -I -B "$@"; }
USAGE="usage: omb-upload.sh (<upload_url> | --dry-run) <required|partial|off> (--base <branch> | --head | --all | --commits <N>) [--only <path>]... [context-file ...]"
[ $# -ge 3 ] || die "$USAGE"
url=$1 dry=0
[ "$url" = --dry-run ] && dry=1
# A dry run asks the server for nothing, so it has no ticket to expire: the same refusal without that sentence.
if [ "$dry" = 1 ]; then SNAPSHOT_EMPTY=$(printf '%s' "$SNAPSHOT_EMPTY" | sed 's/ Without a snapshot this ticket expires on its own\.//'); fi
# The one dispatch point: argv[2] is read here and nowhere else. snap says
# what goes to <upload_url>/repo: whole = the working copy, partial = the
# file list's part of it when one can be built, empty = nothing (diff mode).
case $2 in
  required) snap=whole ;;
  partial) snap=partial ;;
  off) snap= ;;
  *) die "omb-upload: the second argument is required, partial or off, got '$2'; nothing was sent" ;;
esac
shift 2
base= ncommits=
case $1 in
  --base)
    [ $# -ge 2 ] || die "omb-upload: --base needs a branch name; nothing was sent"
    base=$2 scope=base; shift 2
    # Only the shape of a ref: no quote, space or other shell byte, no leading dash.
    case $base in ''|-*|*[!A-Za-z0-9._/-]*) die "omb-upload: '$base' is not a branch name this script accepts (letters, digits, '.', '_', '/', '-'; not starting with '-'); nothing was sent" ;; esac ;;
  --head) scope=head; shift ;;
  --all) scope=all; shift ;;
  --commits)
    [ $# -ge 2 ] || die "omb-upload: --commits needs a number; nothing was sent"
    ncommits=$2 scope=commits; shift 2
    case $ncommits in ''|0*|*[!0-9]*|????*) die "omb-upload: --commits takes a number from 1 to 999, got '$ncommits'; nothing was sent" ;; esac ;;
  *) die "omb-upload: the third argument is the scope (--base <branch>, --head, --all or --commits <N>), got '$1'; nothing was sent" ;;
esac
# --only: a path below the current folder, never a glob or an option (it goes
# to git as a literal pathspec). One per line in $only.
only=
while [ "${1:-}" = --only ]; do
  [ $# -ge 2 ] || die "omb-upload: --only needs a path; nothing was sent"
  o=$2; shift 2
  case $o in ./*) while case $o in ./*) true ;; *) false ;; esac; do o=${o#./}; done; o=${o:-.} ;; esac
  case $o in
    ''|/*|..|../*|*/..|*/../*) die "omb-upload: --only takes a path below the current folder (no leading '/', no '..'), got '$o'; nothing was sent" ;;
    *[[:cntrl:]]*) die "omb-upload: --only got a path with a control character; nothing was sent" ;;
  esac
  only="$only$o$nl"
done
[ "$dry" = 1 ] && [ $# -gt 0 ] && die "omb-upload: --dry-run takes no context files; nothing was sent"
for a; do case $a in -*) die "omb-upload: a context file name may not start with '-' (got '$a'); nothing was sent" ;; esac; done
if [ "$dry" = 0 ]; then
  case $url in "https://$HOST/u/"*) tok=${url#"https://$HOST/u/"} ;; *) die "omb-upload: not an upload URL of $HOST; nothing was sent" ;; esac
  case $tok in ''|*[!A-Za-z0-9_-]*) die "omb-upload: not an upload URL of $HOST; nothing was sent" ;; esac
fi
command -v python3 >/dev/null 2>&1 || die "omb-upload: python3 not found, so nothing could be scanned and nothing was sent" 4
py -c 'import sys; sys.exit(sys.version_info < (3, 7))' || die "omb-upload: python3 3.7 or newer is needed; nothing was sent" 4
[ "$dry" = 1 ] || command -v curl >/dev/null 2>&1 || die "omb-upload: curl not found, so nothing could be sent" 4
# The floor: the tree and pathspec machinery below needs git 2.25.
gv=$(git version 2>/dev/null | sed -n 's/^git version \([0-9][0-9]*\)\.\([0-9][0-9]*\).*/\1 \2/p') || gv=
if [ -z "$gv" ]; then
  die "omb-upload: git was not found or did not say its version; git 2.25 or newer is needed: install or update git; nothing was sent" 4
fi
gmaj=${gv% *} gmin=${gv#* }
[ "$gmaj" -gt 2 ] || { [ "$gmaj" = 2 ] && [ "$gmin" -ge 25 ]; } \
  || die "omb-upload: git $(git version | sed 's/^git version //') found, 2.25 or newer is needed: update git; nothing was sent" 4
DIR=$(cd "$(dirname "$0")" && pwd)
CORE=$DIR/omb_scan.py
[ -f "$CORE" ] || die "omb-upload: the credential detector (omb_scan.py) is not installed beside this script, so nothing could be scanned and nothing was sent. Push the branch and hunt the pushed commit (rung 1), or install the full plugin."

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
# A stopped call is "nothing final known", as the skill reads a call stopped at 600 s.
trap 'exit 75' HUP INT TERM

# A folder without git: packed as the server packs one. Only on "not a git
# repository" (read in the C locale, so a translated git says it the same way)
# AND no .git entry here or above: a repository git refuses to read (an
# ownership check, a .git file whose folder is gone) stops here rather than
# being packed without its .gitignore.
if ! err=$(LC_ALL=C git rev-parse --git-dir 2>&1 >/dev/null); then
  case $err in *"not a git repository"*) ;; *) die "omb-upload: git cannot read this repository ($err); nothing was sent" ;; esac
  p=$(pwd -P)
  while :; do
    [ -e "$p/.git" ] || [ -L "$p/.git" ] && die "omb-upload: $p/.git is there but git cannot read it ($err); nothing was sent. Repair the repository (a worktree or submodule whose git folder moved), then run the same command again."
    [ "$p" = / ] && break
    p=$(dirname "$p")
  done
  [ "$scope" = all ] || die "omb-upload: this folder is not a git repository, so only --all applies (all of it is new code); nothing was sent"
  nogit=1
  export GIT_DIR="$d/w"
  git init -q --bare "$GIT_DIR"
  # GIT_WORK_TREE after the init: `git init` refuses to run while it is set.
  mkdir -p "$GIT_DIR/info"; printf '/.*/\nnode_modules/\n__pycache__/\n/venv/\n/target/\n/dist/\n/build/\n' >> "$GIT_DIR/info/exclude"; export GIT_WORK_TREE="$PWD"
else
  nogit=0
fi

# A git call that no user, system or repository setting reaches, nor any GIT_*
# variable but the ones given: the diff's environment, for the partial copy.
pin() { env -i PATH="$PATH" HOME="$d/h" XDG_CONFIG_HOME="$d/h" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null LC_ALL=C "$@"; }

# The home-folder check, shared by the working-copy tree and the pack: a
# folder that is the home folder or holds it is never read as a project.
home_check() { # $1: what is refused (pack, read)
  [ "${OMB_SNAPSHOT_HOME_OK:-}" = 1 ] && return 0
  h=; [ -n "${HOME:-}" ] && h=$(cd "$HOME" 2>/dev/null && pwd -P) || :; [ -n "$h" ] || { echo "refusing to $1: HOME is not set to a folder this shell can enter, so the home-folder check cannot run; if this folder is the project, run the same command again as one call with OMB_SNAPSHOT_HOME_OK=1 in front of it (OMB_SNAPSHOT_HOME_OK=1 bash .../omb-upload.sh ...)" >&2; exit 1; }
  p=$(pwd -P); case "$h/" in "${p%/}/"*) echo "refusing to $1 $p: it is your home folder or a folder above it; run this from the project folder, or, if this folder is the project itself (a container checkout), run the same command again as one call with OMB_SNAPSHOT_HOME_OK=1 in front of it (OMB_SNAPSHOT_HOME_OK=1 bash .../omb-upload.sh ...)" >&2; exit 1;; esac
}

# `git add -A` that also reaches files outside a sparse checkout's cone: with
# --sparse where git has it (2.34+; before it, plain add -A has no such
# refusal). A skip-worktree entry is left as it is either way, never staged as
# a deletion. $1: a NUL pathspec file ("$d/addx.z": "." and an exclude for
# each untracked nested repository, which add would abort on or pack as an
# empty folder); then options before `add`.
add_all() {
  a=$1; shift
  if git add -h 2>&1 | grep -q -E -e '--(\[no-\])?sparse'; then git "$@" add -A --sparse --pathspec-from-file="$a" --pathspec-file-nul
  else git "$@" add -A --pathspec-from-file="$a" --pathspec-file-nul; fi
}

# The working copy as a tree (step A): an index copy, a private object
# folder, `git add -A`, `git write-tree`, with the user's own git settings on
# purpose: ignore rules, line endings and clean filters decide what a commit
# would hold (LFS files stay pointers). Only a tree id comes out. The user's
# index and objects are never written. A skip-worktree entry stays as it is,
# so a sparse checkout is not a mass deletion; an unmerged path becomes the
# working file, markers and all.
worktree_tree() (
  set -e; umask 077; unset CDPATH; r=$(git rev-parse --show-toplevel); cd "$r"
  home_check read
  o=$(cd "$(git rev-parse --git-path objects)" && pwd); k=$d/j; mkdir -p "$k/o/info"
  printf '%s\n' "$o" > "$k/o/info/alternates"
  cp -p "$(git rev-parse --git-path index)" "$k/i" 2>/dev/null || :
  export GIT_INDEX_FILE="$k/i" GIT_OBJECT_DIRECTORY="$k/o"
  add_all "$d/addx.z" -c splitIndex.maxPercentChange=100
  git -c splitIndex.maxPercentChange=100 write-tree > "$d/D"
)

# The commits the diff runs between, read in the real repository.
empty=$(git hash-object -t tree /dev/null)
from= to=
case $scope in
  base) from=$(git merge-base HEAD "origin/$base" 2>/dev/null) || die "omb-upload: no merge base with origin/$base here (is the branch fetched?); nothing was sent" ;;
  head) from=$(git rev-parse -q --verify 'HEAD^{commit}') || die "omb-upload: there is no commit yet, so --head has nothing to start from: use --all; nothing was sent" ;;
  all) from=$empty ;;
  commits)
    to=$(git rev-parse -q --verify 'HEAD^{commit}') || die "omb-upload: there is no commit yet, so --commits has nothing to send: use --all; nothing was sent"
    from=$(git rev-parse -q --verify "HEAD~$ncommits^{commit}") || {
      [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" != true ] \
        || die "omb-upload: this clone is shallow and holds $ncommits or fewer commits: fetch more history (git fetch --deepen=$ncommits) or use a smaller N; nothing was sent"
      from=$empty
    } ;;
esac
top=$(git rev-parse --show-toplevel)
# What git lists on disk, read once (the nested-repository set below takes its
# disk names from here): an untracked repository is listed as dir/, never
# its files. The working-copy tree's add leaves those dir/ entries out.
set +e
( set -e; unset CDPATH; cd "$top"; if [ -z "$to" ]; then home_check read; fi; git ls-files -z -co --exclude-standard > "$d/disk.z" ); rc=$?
set -e
[ "$rc" = 0 ] || die "omb-upload: the working copy could not be listed (above); nothing was sent"
py -c 'import sys
d = [x for x in open(sys.argv[1], "rb").read().split(b"\0") if x.endswith(b"/")]
open(sys.argv[2], "wb").write(b".\0" + b"".join(b":(exclude,literal)" + x[:-1] + b"\0" for x in d))' "$d/disk.z" "$d/addx.z"
if [ -z "$to" ]; then
  set +e; worktree_tree; rc=$?; set -e
  [ "$rc" = 0 ] || die "omb-upload: the working copy could not be read into a tree (above); nothing was sent"
  to=$(cat "$d/D")
fi
prefix=$(git rev-parse --show-prefix)
objects=$(cd "$(git rev-parse --git-path objects)" && pwd)

# The diff's repository (step B): bare, no work tree, its own empty config and
# no attributes, borrowing the objects of the repository and of step A.
# Every git call on it runs under env -i with an empty HOME: no user, system
# or repository setting, and none of the GIT_* variables, reaches the format.
fmt=$(git rev-parse --show-object-format 2>/dev/null) || fmt=
mkdir "$d/h"
env -i PATH="$PATH" HOME="$d/h" XDG_CONFIG_HOME="$d/h" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null LC_ALL=C \
  git init -q --bare ${fmt:+--object-format=$fmt} "$d/g" 2>/dev/null \
  || env -i PATH="$PATH" HOME="$d/h" XDG_CONFIG_HOME="$d/h" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null LC_ALL=C git init -q --bare "$d/g"
printf '%s\n' "$objects" > "$d/g/objects/info/alternates"
if [ -d "$d/j/o" ]; then printf '%s\n' "$d/j/o" >> "$d/g/objects/info/alternates"; fi

# The listed set for context files (diff mode only), secret names excluded by
# git, and the untracked files git does not ignore (named in the manifest:
# a branch diff of old left them out).
set -f
excl=
for q in $OMB_SECRETS; do excl="$excl:(exclude,top,icase,glob)**/$q$nl:(exclude,top,icase,glob)**/$q/**$nl"; done
set +f
: > "$d/listed"; : > "$d/untracked"
oifs=$IFS; IFS=$nl; set -f
if [ -z "$snap" ] && [ $# -gt 0 ]; then
  ( cd "$top" && git ls-files -z -co --exclude-standard -- ':/' $excl ) > "$d/listed"
fi
if [ "$scope" != commits ] && [ "$nogit" = 0 ]; then
  ( cd "$top" && git ls-files -z -o --exclude-standard -- ':/' ) > "$d/untracked"
fi
set +f; IFS=$oifs
if [ -n "$snap" ] && [ $# -gt 0 ]; then
  echo "omb-upload: context files are not sent with a repository snapshot, it holds them: $*" >&2
  set --
fi

# The payload. The client reads the diff only to decode it (JSON carries
# text); its files, names and counts come from git by path.
OMB_EMPTY_TREE=$empty
export OMB_SECRETS excl only SNAPSHOT_NESTED_NOTE OMB_EMPTY_TREE
set +e
py - "$d" "$DIR" "$from" "$to" "$prefix" "$top" "$PATH" "$snap" "$nogit" "$@" <<'PY'
import json, os, re, subprocess, sys
d, here, frm, to, prefix, top, path, snap, nogit, args = sys.argv[1:10] + [sys.argv[10:]]
sys.path.insert(0, here)
from omb_scan import read_listed

ENV = {"PATH": path, "HOME": d + "/h", "XDG_CONFIG_HOME": d + "/h", "GIT_CONFIG_NOSYSTEM": "1",
       "GIT_CONFIG_GLOBAL": "/dev/null", "LC_ALL": "C"}
FLAGS = ["-c", "core.quotePath=true", "diff-tree", "-r", "-M", "--no-color", "--no-ext-diff", "--no-textconv",
         "--src-prefix=a/", "--dst-prefix=b/", "--submodule=short"]
EXCL = [x for x in os.environ["excl"].split("\n") if x]
# "." is the current folder: its prefix; at the top it is the whole
# repository, so no narrowing at all.
ONLY = [x for x in os.environ["only"].split("\n") if x]
ONLY = [] if "." in ONLY and not prefix else [":(top,literal)" + (prefix + x if x != "." else prefix) for x in ONLY]

NEST = []  # the nested-repository excludes, set below before the first call

def git(extra, specs):
    p = subprocess.run(["git", "--git-dir=" + d + "/g"] + FLAGS + extra + [frm, to, "--"] + specs + NEST,
                       env=ENV, stdout=subprocess.PIPE)
    if p.returncode:
        sys.stderr.write("omb-upload: git could not write the diff; nothing was sent.\n")
        sys.exit(1)
    return p.stdout

def say(msg):
    sys.stderr.write("omb-upload: " + msg + "; nothing was sent.\n")
    sys.exit(1)

def clean1(x):
    if isinstance(x, bytes):
        x = x.decode("utf-8", "replace")
    x = x.encode("utf-8", "surrogateescape").decode("utf-8", "replace")
    return re.sub(r"[\x00-\x1f\x7f]", "?", x)

def names(extra, specs):
    return [n for n in git(extra + ["--name-only", "-z"], specs).split(b"\0") if n]

specs = ONLY + EXCL

# First the REAL repository, before any diff in the bare one below (which
# cannot fetch): there a partial clone fetches what it lacks, into the
# user's own object store, on --dry-run too. Only object ids and blob bytes
# are read here, so the user's settings may apply; the pathspec variables
# that would read our pathspecs another way are dropped.
RENV = {k: v for k, v in os.environ.items()
        if k not in ("GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS")}
if os.path.isdir(d + "/j/o"):
    RENV["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = d + "/j/o"
# 1. Every tree the diff walks, secret-named folders too (a treeless clone
#    fetches them here).
p = subprocess.run(["git", "diff-tree", "-r", "--raw", "--no-renames", "-z", frm, to, "--"] + ONLY,
                   env=RENV, stdout=subprocess.PIPE)
if p.returncode:
    say("git could not list the changed files (a partial clone whose remote is out of reach?)")
raw = [r for r in zip(p.stdout.split(b"\0")[0::2], p.stdout.split(b"\0")[1::2]) if r[1]]
changed = [n for _, n in raw]

# Nested repositories, the server's rule, as ONE set of top-relative folders
# (and gitlink paths) read from the three sources a sent byte can come from:
# nothing at or under a member is sent, by the diff, the snapshot or a
# context file. Names only; a HEAD file is never read.
def out(*a):
    p = subprocess.run(["git"] + list(a), env=RENV, stdout=subprocess.PIPE)
    if p.returncode:
        say("git could not list the trees")
    return p.stdout
def parents(p):
    while b"/" in p:
        p = p.rsplit(b"/", 1)[0]
        yield p
def under(p, S):
    return p in S or any(q in S for q in parents(p))
S = set()
# The disk, as git lists it: an untracked repository (dir/, with or without
# commits), and a HEAD beside a config on disk; "." only without git.
disk = [x for x in open(d + "/disk.z", "rb").read().split(b"\0") if x]
for n in disk:
    if n.endswith(b"/"):
        S.add(n[:-1])
    elif n == b"HEAD" or n.endswith(b"/HEAD"):
        b = n[:-5].rstrip(b"/")
        # Both on disk as files or links (what git stores as blobs): the listing also names index entries a
        # deletion left, and a folder named HEAD or config is no repository's file.
        if all(os.path.isfile(q) or os.path.islink(q) for q in (os.path.join(os.fsencode(top), b, x) for x in (b"HEAD", b"config"))):
            if b:
                S.add(b)
            elif nogit == "1":
                S.add(b".")
# The tree that is sent: gitlinks, and an entry HEAD beside an entry config.
tree = [r.split(b"\t", 1) for r in out("ls-tree", "-r", "-z", "--full-tree", to).split(b"\0") if r]
anyp = set()
for _, n in tree:
    anyp.add(n)
    anyp.update(parents(n))
ents = {n for m, n in tree if not m.startswith(b"160000 ")} # files and links only: no folder (ls-tree -r lists none), no gitlink
for m, n in tree:
    if m.startswith(b"160000 "):
        S.add(n)
    elif n.endswith(b"/HEAD") and n[:-5] + b"/config" in ents:
        S.add(n[:-5])
# The range's other side: a bare repository the range removes or changes, only
# for the folders above a changed path. A gitlink there is no member: it has
# no content in any tree, and its name would hide the files that replace it.
# A folder that was a bare repository before the range has no before side in
# the diff. Gone from the sent tree: one exclude for the folder (no path under
# it has an after side). Still a path there: KEPT, and the tree the diff starts
# from is rewritten below, since a path exclude would hide what is there now
# as well. A gitlink the range removes: one exclude (no tree holds its content).
gone = set()
GONE = []
KEPT = []
if frm != os.environ["OMB_EMPTY_TREE"]:
    cand = sorted(q for q in {q for n in changed for q in parents(n)} if not under(q, S))
    for i in range(0, len(cand), 200):
        part = cand[i:i + 200]
        got = {}
        for r in out("ls-tree", "-z", "--full-tree", frm, "--", *[os.fsdecode(q + x) for q in part for x in (b"/HEAD", b"/config")]).split(b"\0"):
            if r:
                got[r.split(b"\t", 1)[1]] = r.split(b" ")[1]
        for q in part:
            if got.get(q + b"/HEAD") == b"blob" and got.get(q + b"/config") == b"blob":
                gone.add(q)
for q in sorted(gone):
    (KEPT if q in anyp else GONE).append(q)
for r in raw:
    if r[0].startswith(b":160000 ") and r[1] not in anyp:
        gone.add(r[1])
        GONE.append(r[1])
if b"." in S:
    sys.exit(5)  # the folder itself is a bare repository: the shell says so, and no note lists "." before it
# Left out: the members and what the excludes take; a KEPT folder is not left
# out (what is in it now is sent).
left = sorted(S | (gone - set(KEPT)))
if left:
    sys.stderr.write(os.environ["SNAPSHOT_NESTED_NOTE"] + "\n" + "".join("  " + clean1(n) + "\n" for n in left))
open(d + "/nestpaths.z", "wb").write(b"".join(n + b"\0" for _, n in tree if under(n, S)))
# The tree the diff starts from, without the changed names at or under a KEPT
# folder: what is there now is then sent as new files, and nothing of the
# folder's before side is (its old config, the old version of a changed file).
# Rewritten in the bare repository, from the trees on the way to those names
# (the listing above walked them, so a treeless clone has them); --missing, as
# a partial clone lacks the before side's other objects, and none is read.
# shortcut: two git calls per folder on the way to a dropped name, in this rare
# branch only; one `mktree --batch` if such folders ever get deep or wide.
def bare(args, data=None):
    p = subprocess.run(["git", "--git-dir=" + d + "/g"] + args, env=ENV, input=data, stdout=subprocess.PIPE)
    if p.returncode:
        say("git could not rewrite the tree the diff starts from")
    return p.stdout
def without(tree, drop):  # the id of `tree` without the paths in `drop`
    below = {}
    for p in drop:
        if b"/" in p:
            below.setdefault(p.split(b"/", 1)[0], set()).add(p.split(b"/", 1)[1])
    rows = []
    for r in bare(["ls-tree", "-z", tree]).split(b"\0"):
        meta, _, name = r.partition(b"\t")
        if not r or name in drop:
            continue
        # A tree row only: with --only below a path that was a file, the listing
        # has the names under it and not the file itself, which stays as it is
        # (the narrowed diff never reaches it).
        if name in below and meta.split(b" ")[1] == b"tree":
            sub = without(os.fsdecode(meta.split(b" ")[2]), below[name])
            if sub == os.fsencode(os.environ["OMB_EMPTY_TREE"]):
                continue  # nothing left under it: no entry, as git itself writes trees
            meta = b"040000 tree " + sub
        rows.append(meta + b"\t" + name)
    return bare(["mktree", "-z", "--missing"], b"".join(x + b"\0" for x in rows)).strip()
drop = {n for n in changed if any(n == q or n.startswith(q + b"/") for q in KEPT)}
if drop:
    frm = os.fsdecode(without(frm, drop))
    # The real repository reads the new tree from the bare one's object folder.
    RENV["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = os.pathsep.join(
        [d + "/g/objects"] + [x for x in [RENV.get("GIT_ALTERNATE_OBJECT_DIRECTORIES")] if x])
# The excludes: one per member at or above a changed path.
NEST = [":(exclude,top,literal)" + os.fsdecode(q) for q in sorted({q for n in changed for q in [n] + list(parents(n)) if q in S} | set(GONE))]
# 2. One prefetch of every blob the diff reads, in one request: git's diff
#    machinery fetches the missing blobs of a diff as one batch. Its exit
#    status is not read; the blob read below decides.
subprocess.run(["git"] + FLAGS + ["-p", frm, to, "--"] + specs + NEST, env=RENV, stdout=subprocess.DEVNULL)
# 3. The blobs of the files the diff keeps (files and symlinks, both sides).
p = subprocess.run(["git", "diff-tree", "-r", "--raw", "--no-abbrev", "--no-renames", "-z", frm, to, "--"] + specs + NEST,
                   env=RENV, stdout=subprocess.PIPE)
if p.returncode:
    say("git could not list the changed files")
f = p.stdout.split(b"\0")
blobs = {}  # object id -> the paths it is a side of
for meta, name in zip(f[0::2], f[1::2]):
    if not meta.startswith(b":"):
        continue
    om, nm, oid, nid = meta[1:].split(b" ")[:4]
    for mode, oid_ in ((om, oid), (nm, nid)):
        if mode[:2] in (b"10", b"12") and oid_.strip(b"0"):  # a file (100644, 100755) or a symlink (120000)
            blobs.setdefault(oid_, []).append(name)
# 4. One `git cat-file --batch`, read one blob at a time: a text blob that is
#    not UTF-8 makes its paths candidates. A blob with a NUL in its first
#    8000 bytes is binary to git, whose diff then holds none of its bytes.
cand = set()
if blobs:
    with open(d + "/oids", "wb") as o:
        o.write(b"".join(x + b"\n" for x in blobs))
    with open(d + "/oids", "rb") as o:
        p = subprocess.Popen(["git", "cat-file", "--batch"], env=RENV, stdin=o, stdout=subprocess.PIPE)
    try:
        for x in blobs:
            head = p.stdout.readline().split()
            if len(head) != 3 or head[0] != x or head[1] != b"blob":
                raise ValueError
            data = p.stdout.read(int(head[2]) + 1)
            if len(data) != int(head[2]) + 1:
                raise ValueError
            data = data[:-1]
            if b"\0" in data[:8000]:
                continue
            try:
                data.decode("utf-8")
            except UnicodeDecodeError:
                cand.update(blobs[x])
            data = None
    except ValueError:
        p.kill(); p.wait()
        say("git could not read a changed file (a partial clone whose remote is out of reach?)")
    if p.wait():
        say("git could not read a changed file (a partial clone whose remote is out of reach?)")

# Now the bare repository, every object at hand.
every = names(["--no-renames"], ONLY)
# The server's secret FILE names, on the diff as in the pack: kubeconfig files
# and prefixed .env files, unless the name ends in a lower-case source extension.
SECRET_FILE = re.compile(rb"(?i)(kubeconfig|kube[-_]config|\.env\Z|\.env[^a-z0-9])")
SOURCE = re.compile(rb"\.(ts|tsx|js|jsx|mjs|cjs|py|go|java|kt|kts|rb|rs|cs|php|swift|scala|c|cc|cpp|h|hpp|m|ex|exs|dart|lua)\Z")
specs = specs + [":(exclude,top,literal)" + os.fsdecode(n) for n in every
                 if SECRET_FILE.search(n.rsplit(b"/", 1)[-1]) and not SOURCE.search(n.rsplit(b"/", 1)[-1])]
kept = names(["--no-renames"], specs)
keptset = set(kept)
dropped = [n for n in every if n not in keptset]
cand = [n for n in kept if n in cand]
if len(cand) > 200:
    say("more than 200 changed files are not UTF-8 text, too many to leave out. Narrow the diff with --only")
# A candidate is left out only when its own diff is not UTF-8: a Latin-1
# byte far from every change never reaches the diff.
notutf8 = []
for n in cand:
    try:
        git(["-p"], [":(top,literal)" + os.fsdecode(n)]).decode("utf-8")
    except UnicodeDecodeError:
        notutf8.append(n)
specs = specs + [":(exclude,top,literal)" + os.fsdecode(n) for n in notutf8]
try:
    diff = git(["-p"], specs).decode("utf-8")
except UnicodeDecodeError:
    say("the diff is not UTF-8 text even with the non-UTF-8 files left out")
if not diff.strip():
    say("the diff is empty, or nothing is left of it once secret-named, non-UTF-8 and nested-repository files are out, so there is nothing to hunt")
final = names([], specs)
if snap == "partial":
    # The partial copy's inputs, git facts only: the diff's names, and its
    # added lines marked by a byte no header line starts with.
    open(d + "/changed.z", "wb").write(b"".join(n + b"\0" for n in final))
    open(d + "/added", "wb").write(git(["-p", "-U0", "--output-indicator-new=\x01"], specs))
untracked = set(x for x in open(d + "/untracked", "rb").read().split(b"\0") if x)
new = [n for n in final if n in untracked]

files, sent, skipped, dotdot = [], [], [], []
if args:
    listed = set(x for x in open(d + "/listed", "rb").read().split(b"\0") if not under(x, S))
    rtop = os.path.realpath(top)
    for a in args:
        # Lexically below the top level, then opened part by part from it with
        # no symlink followed, and read from the fd that was checked.
        rel = None
        inside = lambda r: r != ".." and not r.startswith("../") and not os.path.isabs(r)
        if not os.path.isabs(a):
            a2 = a
            while a2.startswith("./"):
                a2 = a2[2:]
            if ".." in a2.split("/"):
                dotdot.append(a)
                continue
            rel = prefix + a2  # as given: read_listed refuses a "." or empty part
        else:
            full = os.path.normpath(a)
            for t in (top, rtop):
                if inside(os.path.relpath(full, t)):
                    rel = os.path.relpath(full, t)
                    break
            else:
                # Reached through a link ABOVE the repository: its folder's real path.
                # A link inside the repository is still refused by read_listed.
                r = os.path.relpath(os.path.join(os.path.realpath(os.path.dirname(full)), os.path.basename(full)), rtop)
                if inside(r):
                    rel = r
        content = None
        # The secret FILE rule holds for context files as for the diff.
        if rel is not None and SECRET_FILE.search(os.fsencode(os.path.basename(rel))) and not SOURCE.search(os.fsencode(os.path.basename(rel))):
            rel = None
        if rel is not None:
            got, data = read_listed(rtop, listed, rel)
            if got is not None and data is not None:
                try:
                    content = data.decode("utf-8")
                    rel.encode("utf-8")
                except UnicodeError:
                    content = None
        if content is None:
            skipped.append(a)
        else:
            rel = got.decode("utf-8")
            files.append({"path": rel, "content": content})
            sent.append(rel)
clean = lambda xs: [clean1(x) for x in xs]
def cap(xs):  # the first five names, then how many more
    xs = clean(xs)
    return ", ".join(xs[:5]) + (" and %d more" % (len(xs) - 5) if len(xs) > 5 else "")
json.dump({"diff": diff, "files": files}, open(d + "/payload.json", "w", encoding="utf-8"), ensure_ascii=False)
with open(d + "/names", "w", encoding="utf-8") as f:
    for n in final:
        f.write(clean1(n) + (" (new, untracked)" if n in untracked else "") + "\n")
newline = ""
if new:
    newline = "%d untracked file%s git does not ignore: %s" % (len(new), "" if len(new) == 1 else "s", cap(new))
with open(d + "/meta", "w", encoding="utf-8") as f:
    f.write("\n".join([str(len(final)), ", ".join(clean(sent)), ", ".join(clean(skipped)), cap(dropped),
                       str(len(diff.encode("utf-8"))), cap(notutf8), newline, ", ".join(clean(dotdot))]) + "\n")
PY
rc=$?
set -e
case $rc in
  0) ;;
  5) if [ -n "$snap" ]; then die "$SNAPSHOT_EMPTY"; fi
     die "omb-upload: this folder is itself a bare repository (HEAD beside config); nothing was sent" ;;
  *) exit 1 ;;
esac
{ IFS= read -r nfiles; IFS= read -r ctx_sent; IFS= read -r ctx_skipped; IFS= read -r diff_dropped; IFS= read -r diff_bytes; IFS= read -r diff_notutf8; IFS= read -r diff_new; IFS= read -r ctx_dotdot; } < "$d/meta" || :

scan_off=0
[ "${OHMYBUG_SECRET_SCAN:-1}" = 0 ] && scan_off=1
if [ "$scan_off" = 0 ]; then
  set +e
  py "$CORE" --payload "$d/payload.json"; rc=$?
  set -e
  case $rc in
    0) ;;
    3) die "omb-upload: the diff or a context file carries what looks like a credential (above), so nothing was sent. Remove it or replace each value with [REDACTED], then run the same command again; the ticket stays valid." 3 ;;
    *) die "omb-upload: could not scan the payload for credentials, so nothing was sent" ;;
  esac
fi

# The packing step: the server's own packing recipe, statement for statement, in a
# folder of this script's ($1) instead of its own mktemp. Additions: $2, a
# NUL-separated list of paths to leave out (the credential hits of a first
# pack), removed from the temporary index before write-tree; the tree id
# kept in "$k/t"; and the archive is of a commit of that tree with a fixed
# author, committer and date, not of the tree, so its bytes (mtimes, the pax
# header) do not depend on the time it was packed. The index is the tree the
# diff ends at ($to: the working copy's, or HEAD's with --commits), skip-worktree
# entries and the nested-repository paths left out. Called only as a
# plain statement (see run_pack): on the left of || or in an if, set -e inside
# it would be off, and a failed step would pack a stale tree as a success.
pack() (
  k=$1 drop=$2
  set -e; umask 077; unset CDPATH; r=$(git rev-parse --show-toplevel); cd "$r"
  home_check pack
  o=$(cd "$(git rev-parse --git-path objects)" && pwd); rm -rf "$k"; mkdir "$k"
  cp -p "$(git rev-parse --git-path index)" "$k/i" 2>/dev/null || :; f=$(git rev-parse --show-object-format 2>/dev/null) || :; case $f in sha1|sha256) g=--object-format=$f;; *) g=;; esac; mkdir -p "$k/o/info"; printf '%s\n' "$o" > "$k/o/info/alternates"; if [ -d "$d/j/o" ]; then printf '%s\n' "$d/j/o" >> "$k/o/info/alternates"; fi; export GIT_INDEX_FILE="$k/i" GIT_OBJECT_DIRECTORY="$k/o"; s='-c splitIndex.maxPercentChange=100'
  # A partial clone: every blob the snapshot reads, fetched in ONE request
  # before the index is touched (older git fetches a missing blob one at a
  # time in read-tree and write-tree), into this private object folder; the
  # archive's bare repository cannot fetch at all. The diff's batched
  # prefetch, from the empty tree; its exit status is not read: a blob still
  # missing stops the archive.
  pre() { git -c core.quotePath=true diff-tree -r -p --no-color --no-ext-diff --no-textconv "$empty" "$1" -- > /dev/null || :; }
  # A partial clone: extensions.partialClone (older git) or a promisor remote.
  partial=$(git config --get-regexp '^(extensions\.partialclone|remote\..*\.promisor)$' 2>/dev/null) || partial=
  if [ -n "$partial" ]; then
    if [ "$scope" = commits ]; then pre "$to^{tree}"; elif git rev-parse -q --verify 'HEAD^{tree}' >/dev/null; then pre 'HEAD^{tree}'; fi
  fi
  git ls-files -z -t > "$k/l"; xargs -0 sh -c 'for e; do case $e in "S "*) printf "%s\0" "${e#S }";; esac; done' sh < "$k/l" > "$k/s"
  # The tree the diff ends at, in every scope (the working copy's, or HEAD's
  # with --commits): the nested-repository list was read from it.
  git $s read-tree "$to"
  git $s update-index -z --force-remove --stdin < "$k/s"
  git $s update-index -z --force-remove --stdin < "$d/nestpaths.z"
  git $s update-index -z --force-remove --stdin < "$drop"
  # Secret FILE names (the server's packing rule): kubeconfig files under any
  # name and .env files with a prefix leave the index, unless the name ends in
  # a source-code extension (lower case only: an upper-case one is left out,
  # the safe side). The glob's * stops at /: the file's own name.
  git ls-files -z -- ':(icase,glob)**/*kubeconfig*' ':(icase,glob)**/*kube[-_]config*' ':(icase,glob)**/*.env' ':(icase,glob)**/*.env[!a-z0-9]*' > "$k/k"
  xargs -0 sh -c 'for e; do case $e in *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.py|*.go|*.java|*.kt|*.kts|*.rb|*.rs|*.cs|*.php|*.swift|*.scala|*.c|*.cc|*.cpp|*.h|*.hpp|*.m|*.ex|*.exs|*.dart|*.lua) ;; *) printf "%s\0" "$e";; esac; done' sh < "$k/k" > "$k/x"
  git $s update-index -z --force-remove --stdin < "$k/x"
  # Nothing left to pack (only secret-named files, only nested repositories,
  # only top-level git metadata) is refused here, as the server does; the
  # list is the archive's pathspecs plus the three metadata names. Built once,
  # here, and kept in the positional parameters for the archive below.
  # set -f: a name like *secret* must reach git as a pattern, never be expanded here.
  set -- .
  set -f
  for q in $OMB_SECRETS; do set -- "$@" ":(exclude,icase,glob)**/$q" ":(exclude,icase,glob)**/$q/**"; done
  set +f
  git ls-files -- "$@" ':(exclude,literal).gitmodules' ':(exclude,literal).gitignore' ':(exclude,literal).gitattributes' > "$k/e"
  # Nothing left: a marker, not an exit status (any failed step exits non-zero); run_pack says why.
  [ -s "$k/e" ] || { : > "$k/empty"; exit 1; }
  t=$(git $s write-tree); printf '%s\n' "$t" > "$k/t"
  [ -z "$partial" ] || pre "$t"  # what the index holds beyond HEAD; no request when nothing is missing
  c=$(GIT_AUTHOR_NAME=omb GIT_AUTHOR_EMAIL=omb GIT_AUTHOR_DATE='946684800 +0000' GIT_COMMITTER_NAME=omb GIT_COMMITTER_EMAIL=omb GIT_COMMITTER_DATE='946684800 +0000' git commit-tree --no-gpg-sign -m omb "$t")
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY
  { git init -q --bare $g "$k/g" 2>/dev/null || git init -q --bare "$k/g"; }; mkdir -p "$k/g/info"; printf '%s\n%s\n' "$o" "$k/o" > "$k/g/objects/info/alternates"; if [ -d "$d/j/o" ]; then printf '%s\n' "$d/j/o" >> "$k/g/objects/info/alternates"; fi
  echo '* -filter -text -ident -working-tree-encoding -export-ignore -export-subst' > "$k/g/info/attributes"
  # The partial copy: the file list of the tree just written, built in the
  # archive's bare repository under no setting, then a second tree of exactly
  # those records, handed back to git through stdin (never a pathspec or an
  # argument). Anything short of a list packs the whole tree, with the reason
  # in $k/why; the list never fails the pack. $k/t keeps the whole tree.
  if [ "$snap" = partial ]; then
    if [ "$scope" = all ]; then
      echo 'all of it is new code' > "$k/why"
    elif ! pin OMB_SECRETS="$OMB_SECRETS" ${OMB_TEST_MODE:+"OMB_TEST_MODE=$OMB_TEST_MODE"} ${OMB_TEST_PATHS_LIMITS:+"OMB_TEST_PATHS_LIMITS=$OMB_TEST_PATHS_LIMITS"} python3 -I -B "$DIR/omb_paths.py" "$k/g" "$t" "$d/changed.z" "$d/added" "$k/keep.z" "$k/stats" 2> "$k/err"; then
      # Its last error line, one line of printable bytes, is the reason.
      e=$(tail -n 1 "$k/err" | tr -d '\n' | tr -c '[:print:]' ' ' | cut -c1-200)
      echo "the file list could not be built${e:+: $e}" > "$k/why"
    elif [ ! -s "$k/keep.z" ]; then
      read -r _ _ nch _ < "$k/stats"
      if [ "${nch:-0}" -gt 0 ]; then echo 'every changed file is over 4 MiB, binary or a git-lfs pointer' > "$k/why"
      else echo 'no changed file is in the working copy' > "$k/why"; fi
    elif pin GIT_INDEX_FILE="$k/i2" git --git-dir="$k/g" update-index -z --index-info < "$k/keep.z" \
        && tp=$(pin GIT_INDEX_FILE="$k/i2" git --git-dir="$k/g" write-tree) \
        && cp=$(pin GIT_AUTHOR_NAME=omb GIT_AUTHOR_EMAIL=omb GIT_AUTHOR_DATE='946684800 +0000' GIT_COMMITTER_NAME=omb GIT_COMMITTER_EMAIL=omb GIT_COMMITTER_DATE='946684800 +0000' git --git-dir="$k/g" commit-tree --no-gpg-sign -m omb "$tp"); then
      c=$cp; printf '%s\n' "$tp" > "$k/tp"; : > "$k/partial"
    else
      echo 'the file list could not be built' > "$k/why"
    fi
  fi
  # The list of the nothing-left check above. The server's list ends in a spare
  # repeat of its first secret exclude (a client exclude glued to the last word
  # breaks only the spare): kept for parity.
  set -- "$@" ':(exclude,icase,glob)**/.env*'
  git --git-dir="$k/g" archive --format=tar.gz -o "$k/s.tgz" "$c" -- "$@"
)
run_pack() {
  set +e
  pack "$d/k" "$d/drop"; rc=$?
  set -e
  if [ "$rc" != 0 ] && [ -e "$d/k/empty" ]; then
    [ -s "$d/drop" ] || die "$SNAPSHOT_EMPTY"
    die "omb-upload: nothing is left to pack once the files with a credential match are left out ($(tr '\001-\037\177' '?' < "$d/drop" | tr '\0' '\n' | sed '/^$/d' | awk 'NR > 1 { printf ", " } { printf "%s", $0 }')); remove or redact the credentials, then run the same command again; nothing was sent"
  fi
  [ "$rc" = 0 ] || die "omb-upload: the repository could not be packed (above); nothing was sent"
}

# Pack and scan the snapshot. A hit leaves its files out: pack again without
# them, and that second pack is what gets scanned and sent.
dropped=
snapshot() {
  : > "$d/drop"
  run_pack
  [ "$scan_off" = 1 ] && return 0
  set +e
  py "$CORE" --snapshot "$d/k/s.tgz" "$d/hits" > "$d/count"; rc=$?
  set -e
  # A partial list is rebuilt on each pack, so a repack can bring in files the
  # last scan never saw: drop their hits too, while each pass adds a new one.
  # Bounded: every pass drops at least one more file, and 5 passes stop it.
  i=0
  while [ "$rc" = 3 ] && [ -s "$d/hits" ] && [ "$i" -lt 5 ]; do
    i=$((i + 1))
    n0=$(tr -cd '\0' < "$d/drop" | wc -c)
    cat "$d/hits" >> "$d/drop"
    py -c 'import sys; p = sys.argv[1]; r = [x for x in open(p, "rb").read().split(b"\0") if x]; open(p, "wb").write(b"".join(x + b"\0" for x in dict.fromkeys(r)))' "$d/drop"
    [ "$(tr -cd '\0' < "$d/drop" | wc -c)" -gt "$n0" ] || break
    run_pack
    dropped=$(tr '\001-\037\177' '?' < "$d/drop" | tr '\0' '\n' | sed '/^$/d' | awk 'NR > 1 { printf ", " } { printf "%s", $0 }')
    set +e
    py "$CORE" --snapshot "$d/k/s.tgz" "$d/hits" > "$d/count"; rc=$?
    set -e
  done
  case $rc in
    0) ;;
    *) die "omb-upload: could not scan the repository snapshot clean for credentials, so nothing was sent" ;;
  esac
}

kb() { awk -v b="$1" 'BEGIN { if (b < 1048576) printf "%d KB", int((b + 1023) / 1024); else printf "%.1f MB", b / 1048576 }'; }
files() { [ "$1" = 1 ] && printf '1 %sfile' "${2:+$2 }" || printf '%s %sfiles' "$1" "${2:+$2 }"; }
npat=$(set -f; set -- $OMB_SECRETS; echo $#)
manifest() { # $1: what the snapshot part says
  line="OhMyBug upload → $HOST: diff $(kb "$diff_bytes") ($(files "$nfiles"))$1"
  [ -n "$ctx_sent" ] && line="$line, context files: $ctx_sent"
  [ -n "$diff_dropped" ] && line="$line. Left out of the diff as secret-named: $diff_dropped"
  [ -n "$diff_notutf8" ] && line="$line. Left out of the diff as not UTF-8 text: $diff_notutf8"
  [ -n "$diff_new" ] && line="$line. The diff includes $diff_new"
  [ -n "$ctx_skipped" ] && line="$line. Not sent (secret-named, in a nested repository, not listed by git, outside the repository, not a regular file, through a symlink, or not UTF-8): $ctx_skipped"
  [ -n "$ctx_dotdot" ] && line="$line. Not sent (a path with '..'; give it below the current folder, or as a full path): $ctx_dotdot"
  if [ "$scan_off" = 1 ]; then
    line="$line. Credential scan: off (OHMYBUG_SECRET_SCAN=0)."
  elif [ -n "$dropped" ]; then
    line="$line. Credential scan: the diff is clean; left out of the snapshot for a credential match: $dropped."
  else
    line="$line. Credential scan: clean."
  fi
  printf '%s\n' "$line"
}
snapline() {
  snapof=; [ "$scope" = commits ] && snapof=" of HEAD"
  t=$(cat "$d/k/t")
  if [ -e "$d/k/partial" ]; then partline; return; fi
  total=$(git --git-dir="$d/k/g" ls-tree -r "$t" | grep -c ' blob ' || :)
  size=$(kb "$(wc -c < "$d/k/s.tgz" | tr -d ' ')")
  # The file count is the scanner's (it read every member); with the scan off there is none.
  # Secret-named: what the archive's excludes took out of the tree, and what
  # the secret FILE rule took out of the index before the tree was written.
  nx=$(tr -cd '\0' < "$d/k/x" | wc -c | tr -d ' ')
  if [ "$scan_off" = 1 ]; then
    printf ' + repository snapshot%s of %s, %s packed. Left out: git-ignored files, submodules and nested repositories, secret-named files' "$snapof" "$(files "$total")" "$size"
  else
    packed=$(cat "$d/count")
    printf ' + repository snapshot%s of %s, %s packed. Left out: git-ignored files, submodules and nested repositories, %s' "$snapof" "$(files "$packed")" "$size" "$(files "$((total - packed + nx))" secret-named)"
  fi
  printf ' (.env*, *.pem, *.key and %s more patterns, kubeconfig files and *.env files), LFS content (pointers only)' "$((npat - 3))"
  if [ "$nogit" = 1 ]; then printf '; folder without git: top-level dot-folders, node_modules, __pycache__ and build output also left out'; fi
  if [ "$snap" = partial ]; then
    if [ "$scope" = commits ]; then whole='the whole snapshot of HEAD'; else whole='the whole working copy'; fi
    printf '. A partial copy was asked for and not built (%s), so %s goes' "$(cat "$d/k/why")" "$whole"
  fi
}
# The partial copy's line: what of the whole tree goes, by kind, and the rest.
partline() {
  read -r kept nhead nchanged nman ncall _ cut < "$d/k/stats"
  inpart=$(git --git-dir="$d/k/g" ls-tree -r "$(cat "$d/k/tp")" | grep -c ' blob ' || :)
  total=$(git --git-dir="$d/k/g" ls-tree -r "$t" | grep -c ' blob ' || :)
  size=$(kb "$(wc -c < "$d/k/s.tgz" | tr -d ' ')")
  if [ "$scan_off" = 1 ]; then packed=$inpart; else packed=$(cat "$d/count"); fi
  case $cut in
    files) callers="files that use the changed names not searched (more than 200,000 files)" ;;
    bytes) callers="files that use the changed names not searched (more than 512 MB of files)" ;;
    *) if [ "$ncall" = 1 ]; then callers="1 file that uses the changed names"; else callers="$ncall files that use the changed names"; fi ;;
  esac
  if [ "$nman" = 1 ]; then man="1 build manifest"; else man="$nman build manifests"; fi
  printf ' + partial repository snapshot%s: %s of %s (%s of %s changed, %s, %s), %s packed. Left out: every other file, git-ignored files, submodules and nested repositories' \
    "$snapof" "$packed" "$(files "$total")" "$nhead" "$nchanged" "$man" "$callers" "$size"
  if [ "$scan_off" = 1 ]; then printf ', secret-named files'; else printf ', %s' "$(files "$((inpart - packed))" secret-named)"; fi
  printf ' (.env*, *.pem, *.key and %s more patterns, kubeconfig files and *.env files), LFS files' "$((npat - 3))"
}

# One request per door, no retry and no overall time limit: the server's own
# limits end a slow transfer (408 at 300 s); a connection that moves no byte
# for 120 s (a stalled answer) ends as no answer. A status curl
# printed is the answer even when the transfer then failed (an early 409, a
# 413 or a 408 close the connection mid-upload), except a 2xx: that body was
# cut, so it is no answer (000). A 1xx as the last status is no answer either. The body and header files are new per request.
req() { # method url [file content-type] -> $code, body in $d/body, headers in $d/hdr
  : > "$d/body"; : > "$d/hdr"
  if [ $# -gt 2 ]; then
    code=$(curl -q -sS --connect-timeout 10 --speed-limit 1 --speed-time 120 -o "$d/body" -D "$d/hdr" -w '%{http_code}' -X "$1" -H "content-type: $4" --data-binary @"$3" "$2") || case $code in [3-5][0-9][0-9]) ;; *) code=000 ;; esac
  else
    code=$(curl -q -sS --connect-timeout 10 --speed-limit 1 --speed-time 120 -o "$d/body" -D "$d/hdr" -w '%{http_code}' -X "$1" "$2") || case $code in [3-5][0-9][0-9]) ;; *) code=000 ;; esac
  fi
  case $code in 1??) code=000 ;; esac
}
# A string field of the JSON answer, one line, control bytes as spaces; empty
# when absent. Only compared or printed, never evaluated.
field() { py -c 'import json, re, sys
try: v = json.load(open(sys.argv[1], encoding="utf-8")).get(sys.argv[2])
except Exception: v = None
print(re.sub(r"[\x00-\x1f\x7f]", " ", v) if isinstance(v, str) else "")' "$d/body" "$1"; }
body() { [ -s "$d/body" ] && { tr '\n' ' ' < "$d/body"; echo; }; :; }
# Seconds only, at most 9 digits; anything else (a date, a longer number) is not read.
retry_after() { sed -n 's/^[Rr][Ee][Tt][Rr][Yy]-[Aa][Ff][Tt][Ee][Rr]:[[:space:]]*\([0-9]\{1,9\}\)[[:space:]]*$/\1/p' "$d/hdr" 2>/dev/null | tail -n 1; }
rerun() { body; die "omb-upload: no final answer from the server. Call get_findings for this review: with awaiting_upload true, run the same command again${1:+ in about $1 seconds}; otherwise do what it says." 75; }
GONE="the ticket is used or expired; the payload was not sent. Call get_findings for this review: if it is running, watch it; else submit again."
slow() {
  if [ -n "$snap" ]; then how="diff mode at https://$HOST/me/policy, or push and hunt the pushed commit"; else how="push and hunt the pushed commit"; fi
  die "omb-upload: the $1 did not reach the server in 5 minutes on this connection; the same command would take as long. Tell the user: $how."
}

# The retire door, only on a digest mismatch: one DELETE, and the payload is never sent.
retire() {
  req DELETE "$url"
  case $code in
    200) nx=$(field next); if [ -n "$nx" ]; then printf '%s\n' "$nx"; else body; fi
         die "omb-upload: the ticket held a snapshot of another state of this working copy, so it was retired and nothing was hunted. Submit again as above and run this command with the new upload_url." ;;
    404|410) body; die "omb-upload: $GONE" ;;
    429|503) rerun "$(retry_after)" ;;
    000|5??) rerun ;;
    *) body; die "omb-upload: the request to retire the ticket was refused (HTTP $code, above), and the payload was not sent. The ticket holds a snapshot of another state of this working copy: call get_findings for this review and tell the user." ;;
  esac
}

send_snapshot() {
  # The mark goes only with a partial copy that was really packed.
  mark=; [ -e "$d/k/partial" ] && mark='?pack=partial'
  req POST "$url/repo$mark" "$d/k/s.tgz" application/gzip
  case $code in
    200) ;;
    400) [ "$(field code)" = snapshot_mark_unknown ] || { body; die "omb-upload: the snapshot was refused (HTTP 400, above); the payload was not sent."; }
         body; die "omb-upload: the server refused the partial mark (HTTP 400, above); nothing was stored and the ticket stays valid. Run the same command again with required in place of partial, and update the plugin." ;;
    409) [ "$(field code)" = snapshot_taken ] || { body; die "omb-upload: the snapshot was refused (HTTP 409, above); the payload was not sent."; }
         have=$(field sha256)
         [ -n "$have" ] || { body; die "omb-upload: the ticket already holds a snapshot and the server did not say which; the payload was not sent. Call get_findings for this review."; }
         [ "$have" = "$sha" ] || retire
         echo "omb-upload: the server already holds this snapshot, byte for byte; sending the payload." ;;
    410) body; [ "$(field code)" = snapshot_partial ] || die "omb-upload: $GONE"
         die "omb-upload: this was a deep-hunt ticket and it is retired; nothing was hunted or billed. Submit the deep hunt again and run this command with required." ;;
    404) body; die "omb-upload: $GONE" ;;
    413) body; die "omb-upload: the snapshot was refused (HTTP 413, above); the payload was not sent. The same command would get the same answer." ;;
    408) slow snapshot ;;
    429|503) rerun "$(retry_after)" ;;
    000|5??) rerun ;;
    *) body; die "omb-upload: the snapshot was refused (HTTP $code, above); the payload was not sent." ;;
  esac
}

if [ -n "$snap" ]; then
  snapshot
  # The digest of the exact file posted, as the server hashes what it stores.
  sha=$(py -c 'import hashlib, sys
h = hashlib.sha256()
with open(sys.argv[1], "rb") as f:
    for b in iter(lambda: f.read(1 << 20), b""):
        h.update(b)
print(h.hexdigest())' "$d/k/s.tgz")
  manifest "$(snapline)"
else
  manifest ", no repository snapshot (diff mode)"
fi
if [ "$dry" = 1 ]; then
  cat "$d/names"
  exit 0
fi
[ -n "$snap" ] && send_snapshot
req POST "$url" "$d/payload.json" application/json
case $code in
  200) body; exit 0 ;;
  409) if [ -z "$snap" ] && [ "$(field code)" = snapshot_required ]; then
         body; die "omb-upload: diff mode was turned off after this ticket was handed out. Call get_findings for this review and run the command again with the snapshot value it gives, without context files."
       fi
       body; die "omb-upload: the payload was refused (HTTP 409, above)." ;;
  410) body; [ "$(field code)" = snapshot_partial_unsupported ] && die "omb-upload: the hunt was not started and nothing was billed. Submit again as above and run this command with the value the new ticket gives."
       die "omb-upload: the ticket is used or expired. Call get_findings for this review: if it is running, watch it; else submit again." ;;
  404) body; die "omb-upload: the ticket is used or expired. Call get_findings for this review: if it is running, watch it; else submit again." ;;
  413) body; die "omb-upload: the payload was refused (HTTP 413, above). The same command would get the same answer." ;;
  408) slow payload ;;
  429|503) rerun "$(retry_after)" ;;
  000|5??) rerun ;;
  *) body; die "omb-upload: the payload was refused (HTTP $code, above)." ;;
esac
