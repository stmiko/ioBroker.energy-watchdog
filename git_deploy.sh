#!/bin/bash

# --- ioBroker.energy-watchdog Git deployment script ---
# Checks the adapter, commits the changes and pushes them to GitHub.
# Creates a release on request: GitHub then publishes it to npm.
#
# Usage without the menu: ./git_deploy.sh release [patch|minor|major], short: 1|2|3 or p|mm|ma
#
# Version of this script, independent of the version of the adapter.
# Increase VERSION and add an entry with every change:
#   patch = fixes, minor = new functions, major = changed usage
#
# Changelog:
# 1.2.1 (2026-12-27)
#   - Stalled SSH connections to GitHub are closed after about 30 seconds instead of waiting forever
#   - The tag of a release is checked via HTTPS, an unreachable GitHub is no longer mistaken for a missing tag
#   - Added this changelog
# 1.2.0 (2026-12-27)
#   - Short input for the type of the release: 1/p = patch, 2/mm = minor, 3/ma = major
#   - Unknown input is asked again instead of aborting the release
#   - The selected type and the new version are shown
# 1.1.0 (2026-12-26)
#   - First version in the repository: checks, commit, push, comparison with GitHub, hard reset and release

VERSION="1.2.1"

PROJECT_DIR="${PROJECT_DIR:-$(dirname "$(readlink -f "$0")")}"
BRANCH="main"
SSH_KEY="$HOME/.ssh/id_ed25519"
PACKAGE="iobroker.energy-watchdog"
GITHUB_REPO="stmiko/ioBroker.energy-watchdog"
WIP_HEADING="### **WORK IN PROGRESS**"

# Gives up after about 30 seconds if the connection to GitHub stalls instead of waiting forever
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3}"

GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

LOG_DIR=$(mktemp -d) || exit 1
SSH_AGENT_STARTED=false

cleanup() {
    [ "$SSH_AGENT_STARTED" = true ] && ssh-agent -k > /dev/null 2>&1
    rm -rf "$LOG_DIR"
}
trap cleanup EXIT

fail() {
    echo -e "\n${RED}❌ $1${NC}"
    exit 1
}

has_remote() {
    git remote get-url origin > /dev/null 2>&1
}

# Loads the SSH key only if the remote uses SSH and no agent with a key is running yet
load_ssh_key() {
    case "$(git remote get-url origin)" in
        git@*|ssh://*) ;;
        *) return 0 ;;
    esac
    if [ ! -f "$SSH_KEY" ] || ssh-add -l > /dev/null 2>&1; then
        return 0
    fi
    echo -e "\n${YELLOW}🔑 SSH-Key wird geladen...${NC}"
    eval "$(ssh-agent -s)" > /dev/null
    SSH_AGENT_STARTED=true
    ssh-add "$SSH_KEY" || fail "SSH-Key konnte nicht geladen werden."
}

remote_branch_exists() {
    git rev-parse --verify -q "origin/$BRANCH" > /dev/null
}

# Checks via HTTPS whether a tag exists on GitHub: 0 = yes, 1 = no, 2 = GitHub cannot be reached
remote_tag_exists() {
    local tags
    tags=$(GIT_TERMINAL_PROMPT=0 timeout 30 git ls-remote --tags "https://github.com/$GITHUB_REPO.git" "refs/tags/$1") ||
        return 2
    [ -n "$tags" ]
}

# Runs "npm <arguments>" and shows the output only if it fails
run_step() {
    local name="$1"
    shift
    if npm "$@" > "$LOG_DIR/$name.log" 2>&1; then
        echo -e "${GREEN}✅ $name${NC}"
    else
        echo -e "${RED}❌ $name${NC}"
        return 1
    fi
}

run_checks() {
    local with_tests="$1" failed=false pid name
    local pids=()

    echo -e "\n${YELLOW}🔨 Baue und prüfe den Adapter...${NC}"
    if ! run_step build run build; then
        tail -n 60 "$LOG_DIR/build.log"
        return 1
    fi

    # Independent of each other, so they run at the same time
    run_step check run check & pids+=($!)
    run_step lint run lint & pids+=($!)
    if [ "$with_tests" = true ]; then
        run_step test test & pids+=($!)
        run_step integration run test:integration & pids+=($!)
    fi
    for pid in "${pids[@]}"; do
        wait "$pid" || failed=true
    done

    if [ "$failed" = true ]; then
        for name in check lint test integration; do
            if [ -s "$LOG_DIR/$name.log" ]; then
                echo -e "\n${CYAN}--- Ausgabe: $name ---${NC}"
                tail -n 60 "$LOG_DIR/$name.log"
            fi
        done
        return 1
    fi
}

# Loads the SSH key and makes sure that there is nothing newer on GitHub
sync_remote() {
    load_ssh_key
    git fetch origin || fail "GitHub ist nicht erreichbar oder die Anmeldung fehlt."
    if remote_branch_exists && ! git merge-base --is-ancestor "origin/$BRANCH" HEAD; then
        fail "Auf GitHub gibt es neuere Commits. Bitte zuerst 'git pull' ausführen."
    fi
}

deploy() {
    local with_tests="$1" answer message

    if has_remote; then
        sync_remote
    else
        echo -e "\n${YELLOW}⚠️  Kein GitHub-Remote eingerichtet: Es wird nur lokal committet.${NC}"
    fi

    run_checks "$with_tests" || fail "Prüfungen fehlgeschlagen. Es wurde nichts committet oder gepusht."

    if [ -n "$(git status --porcelain)" ]; then
        echo -e "\n${YELLOW}Diese Dateien werden committet:${NC}"
        git status -s
        read -r -p "Alle übernehmen? (j/N): " answer
        [[ "${answer,,}" =~ ^(j|ja|y|yes)$ ]] || fail "Abbruch durch Benutzer."
        read -r -p "✍️  Commit-Nachricht (Englisch): " message
        [ -n "$message" ] || fail "Die Commit-Nachricht darf nicht leer sein."
        git add -A || fail "git add ist fehlgeschlagen."
        git commit -m "$message" || fail "Der Commit ist fehlgeschlagen."
    else
        echo -e "\n${GREEN}Keine neuen Änderungen zum Committen.${NC}"
    fi

    if ! has_remote; then
        echo -e "\n${YELLOW}Lokal gespeichert, NICHT gepusht (kein Remote).${NC}"
        exit 0
    fi
    git push -u origin "$BRANCH" || fail "Der Push ist fehlgeschlagen. Der Commit ist lokal gespeichert."
    echo -e "\n${GREEN}✅ Zu GitHub gepusht. Die CI prüft jetzt den Stand.${NC}"
    exit 0
}

# Entries for the next version from the changelog in README.md
wip_entries() {
    awk -v heading="$WIP_HEADING" '
        $0 == heading { found = 1; next }
        /^##/ { found = 0 }
        found && /^\* / { print }
    ' README.md
}

# Adds a line for the next version to the changelog
add_changelog_entry() {
    ENTRY="* ($(git config user.name)) $1" HEADING="$WIP_HEADING" node -e '
        const fs = require("node:fs");
        const { ENTRY, HEADING } = process.env;
        const lines = fs.readFileSync("README.md", "utf8").split("\n");
        const heading = lines.indexOf(HEADING);
        if (heading >= 0) {
            lines.splice(heading + 1, 0, ENTRY);
        } else {
            const changelog = lines.indexOf("## Changelog");
            const latest = lines.findIndex((line, index) => index > changelog && line.startsWith("### "));
            if (changelog < 0 || latest < 0) {
                process.exit(1);
            }
            lines.splice(latest, 0, HEADING, ENTRY, "");
        }
        fs.writeFileSync("README.md", lines.join("\n"));
    '
}

package_version() {
    node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version'
}

next_version() {
    BUMP="$1" CURRENT="$(package_version)" node -p '
        const [major, minor, patch] = process.env.CURRENT.split(".").map(Number);
        ({ major: [major + 1, 0, 0], minor: [major, minor + 1, 0], patch: [major, minor, patch + 1] })[
            process.env.BUMP
        ].join(".")
    '
}

# Translates the short input for the type of the release, fails if it is unknown
parse_bump() {
    case "${1,,}" in
        1|p|patch) echo patch ;;
        2|mm|minor) echo minor ;;
        3|ma|major) echo major ;;
        *) return 1 ;;
    esac
}

# Result of the release run on GitHub, empty while it is running or cannot be queried
ci_result() {
    curl -sf -m 15 "https://api.github.com/repos/$GITHUB_REPO/actions/runs?branch=v$1&per_page=1" |
        node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).workflow_runs[0]?.conclusion ?? ""' 2> /dev/null
}

wait_for_npm() {
    local version="$1" minute result
    local actions="https://github.com/$GITHUB_REPO/actions"

    echo -e "\n${YELLOW}⏳ GitHub testet und veröffentlicht v$version, das dauert etwa 10 Minuten.${NC}"
    echo "   $actions"
    echo "   Strg+C beendet nur das Warten, das Release läuft auf GitHub weiter."
    for ((minute = 0; minute < 30; minute++)); do
        if curl -sf -m 15 -o /dev/null "https://registry.npmjs.org/$PACKAGE/$version"; then
            echo -e "\n\n${GREEN}✅ $PACKAGE $version ist auf npm.${NC}"
            echo -e "\nAuf dem Produktivsystem installieren:"
            echo -e "${CYAN}   iob url $PACKAGE@$version${NC}\n"
            return 0
        fi
        result=$(ci_result "$version")
        if [ -n "$result" ] && [ "$result" != "success" ]; then
            echo ""
            fail "Der Lauf auf GitHub ist fehlgeschlagen ($result), v$version ist nicht auf npm: $actions"
        fi
        echo -n "."
        sleep 60
    done
    echo ""
    fail "v$version ist nach 30 Minuten nicht auf npm. Bitte den Lauf prüfen: $actions"
}

# Asks for everything first and then runs without further input
release() {
    local bump="$1" entries entry="" message="" changes version answer

    has_remote || fail "Kein GitHub-Remote eingerichtet, Release nicht möglich."
    sync_remote

    if [ -z "$bump" ]; then
        echo -e "\nAktuelle Version: $(package_version)"
        echo "  1) patch = $(next_version patch)  Fehlerbehebungen, Kleinigkeiten       (1, p oder Enter)"
        echo "  2) minor = $(next_version minor)  neue Funktionen                       (2 oder mm)"
        echo "  3) major = $(next_version major)  Benutzer muss etwas anpassen          (3 oder ma)"
        while true; do
            read -r -p "Art des Releases (1-3, Standard: 1): " answer || fail "Abbruch durch Benutzer."
            bump=$(parse_bump "${answer:-1}") && break
            echo -e "${RED}Unbekannte Eingabe: $answer${NC}"
        done
    else
        bump=$(parse_bump "$1") || fail "Unbekannte Art des Releases: $1"
    fi
    echo -e "${GREEN}Gewählt: $bump, neue Version $(next_version "$bump")${NC}"
    version=$(next_version "$bump")
    remote_tag_exists "v$version"
    case $? in
        0) fail "Das Tag v$version gibt es auf GitHub schon." ;;
        2) fail "GitHub ist nicht erreichbar, das Tag v$version konnte nicht geprüft werden." ;;
    esac

    entries=$(wip_entries)
    if [ -z "$entries" ]; then
        echo -e "\n${YELLOW}Im Changelog steht noch nichts für die neue Version.${NC}"
        read -r -p "✍️  Was ist neu? (Englisch, eine Zeile): " entry
        [ -n "$entry" ] || fail "Ohne Changelog-Eintrag ist kein Release möglich."
        entries="* ($(git config user.name)) $entry"
    fi

    changes=$(git status --porcelain)
    if [ -n "$changes" ]; then
        echo -e "\n${YELLOW}Diese Dateien werden vorher committet:${NC}"
        git status -s
        read -r -p "✍️  Commit-Nachricht (Englisch): " message
        [ -n "$message" ] || fail "Die Commit-Nachricht darf nicht leer sein."
    fi

    echo -e "\n${CYAN}--- Release v$version ---${NC}"
    echo "$entries"
    echo -e "${YELLOW}Die Version wird öffentlich auf npm und kann nicht zurückgenommen werden.${NC}"
    read -r -p "Jetzt testen und veröffentlichen? (j/N): " answer
    [[ "${answer,,}" =~ ^(j|ja|y|yes)$ ]] || fail "Abbruch durch Benutzer, nichts geändert."

    run_checks true || fail "Prüfungen fehlgeschlagen. Es wurde nichts committet oder veröffentlicht."
    [ "$(git status --porcelain)" = "$changes" ] ||
        fail "Während der Prüfungen haben sich Dateien geändert. Bitte neu starten."

    if [ -n "$entry" ]; then
        add_changelog_entry "$entry" || fail "Der Changelog in README.md konnte nicht ergänzt werden."
    fi
    if [ -n "$(git status --porcelain)" ]; then
        git add -A || fail "git add ist fehlgeschlagen."
        git commit -m "${message:-Update changelog}" || fail "Der Commit ist fehlgeschlagen."
    fi

    # The changes were already confirmed above, so the prompt of the "manual-review" plugin is skipped
    CONFIG="$LOG_DIR/release.json" node -e '
        const fs = require("node:fs");
        const config = JSON.parse(fs.readFileSync(".releaseconfig.json", "utf8"));
        config.plugins = config.plugins.filter(plugin => plugin !== "manual-review");
        fs.writeFileSync(process.env.CONFIG, JSON.stringify(config));
    ' || fail "Die Datei .releaseconfig.json kann nicht gelesen werden."
    npm run release -- "$bump" --yes --config "$LOG_DIR/release.json" ||
        fail "Das Release ist fehlgeschlagen. Vor einem neuen Versuch 'git status' und 'git log' prüfen."
    # The release is only triggered once the tag is on GitHub
    remote_tag_exists "v$version"
    case $? in
        1) fail "Das Tag v$version fehlt auf GitHub. Bitte 'git status' und 'git log' prüfen." ;;
        2) echo -e "${YELLOW}Das Tag v$version konnte nicht geprüft werden, GitHub antwortet gerade nicht.${NC}" ;;
    esac

    wait_for_npm "$version"
    exit 0
}

show_diff() {
    local file
    echo -e "\n${YELLOW}--- Nicht committete Änderungen ---${NC}"
    if [ -n "$(git status --porcelain)" ]; then git status -s; else echo "Keine."; fi

    echo -e "\n${YELLOW}--- Noch nicht gepushte Commits ---${NC}"
    if has_remote; then
        load_ssh_key
        git fetch origin || echo -e "${RED}GitHub nicht erreichbar, der Vergleich kann veraltet sein.${NC}"
    fi
    if remote_branch_exists; then
        git --no-pager log --oneline "origin/$BRANCH..HEAD"
    else
        echo "Auf GitHub gibt es noch keinen Stand zum Vergleichen."
    fi

    read -r -p "Datei im Detail ansehen (Pfad, leer = nein): " file
    [ -z "$file" ] || git --no-pager diff HEAD -- "$file"
    echo ""
}

hard_reset() {
    local confirm stamp
    has_remote || { echo -e "${RED}Kein GitHub-Remote eingerichtet, Reset nicht möglich.${NC}\n"; return; }
    load_ssh_key
    git fetch origin || fail "GitHub ist nicht erreichbar."
    remote_branch_exists || fail "Auf GitHub gibt es keinen Zweig '$BRANCH'."

    echo -e "\n${RED}⚠️  ACHTUNG: HARTER RESET ⚠️${NC}"
    echo -e "${YELLOW}Der Projektordner wird auf den Stand von GitHub zurückgesetzt.${NC}"
    echo "Der jetzige Stand wird vorher gesichert (Backup-Zweig und git stash)."
    read -r -p "Zum Bestätigen 'ja' schreiben: " confirm
    [ "$confirm" = "ja" ] || { echo -e "${GREEN}Abgebrochen, nichts geändert.${NC}\n"; return; }

    stamp=$(date +%Y%m%d-%H%M%S)
    git branch "backup/$stamp" || fail "Backup-Zweig konnte nicht angelegt werden."
    if [ -n "$(git status --porcelain)" ]; then
        git stash push -u -m "git_deploy $stamp" || fail "Sicherung fehlgeschlagen, nichts zurückgesetzt."
    fi
    git reset --hard "origin/$BRANCH" || fail "Der Reset ist fehlgeschlagen."
    echo -e "${GREEN}✅ Zurückgesetzt. Sicherung: Zweig backup/$stamp, Änderungen in 'git stash list'.${NC}\n"
}

cd "$PROJECT_DIR" || fail "Projektordner nicht gefunden: $PROJECT_DIR"
[ "$(git branch --show-current)" = "$BRANCH" ] || fail "Der Zweig '$BRANCH' ist nicht ausgecheckt."

case "$1" in
    "") ;;
    release) release "$2" ;;
    *) fail "Unbekannter Aufruf. Möglich ist: $0 release [patch|minor|major] (kurz: 1|2|3 oder p|mm|ma)" ;;
esac

while true; do
    echo -e "${CYAN}==========================================${NC}"
    echo -e "${CYAN}   ENERGY-WATCHDOG GIT DEPLOYMENT v${VERSION}${NC}"
    echo -e "${CYAN}==========================================${NC}"
    echo "1) Deployment: alle Tests, Commit, Push zu GitHub"
    echo "2) Deployment ohne Tests (nur Build, Typprüfung, Lint)"
    echo "3) Unterschiede überprüfen (lokal vs GitHub)"
    echo "4) Notfall: Hard Reset auf GitHub-Stand"
    echo "5) Release: alle Tests, neue Version, Veröffentlichung auf npm"
    echo "6) Abbrechen"
    echo ""
    read -r -p "Wähle eine Option (1-6, Standard: 1): " OPTION || exit 0
    case "${OPTION:-1}" in
        1) deploy true ;;
        2) deploy false ;;
        3) show_diff ;;
        4) hard_reset ;;
        5) release "" ;;
        *) echo "Abbruch."; exit 0 ;;
    esac
done
