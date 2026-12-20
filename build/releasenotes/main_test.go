package main

import (
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

func TestRender(t *testing.T) {
	if got := render(nil); got != "No changes.\n" {
		t.Fatalf("empty render = %q, want %q", got, "No changes.\n")
	}

	input := []commit{
		{Author: "Alice", Email: "a@example.com", Subject: "random note"},
		{Author: "dependabot[bot]", Email: "49699333+dependabot[bot]@users.noreply.github.com", Subject: "chore(deps): bump x from 1 to 2 (#12)"},
		{Author: "Bob", Email: "b@example.com", Subject: "build(deps): bump y"},
		{Author: "Alice", Email: "a@example.com", Subject: "fix: handle <h1> safely"},
		{Author: "Alice", Email: "a@example.com", Subject: "fix: handle <h1> safely (#99)"},
		{Author: "Alice", Email: "a@example.com", Subject: "feat(web): add sitemap"},
		{Author: "Alice", Email: "a@example.com", Subject: "feat(api)!: drop legacy field"},
		{Author: "Alice", Email: "a@example.com", Subject: "ci: run vet"},
		{Author: "Alice", Email: "a@example.com", Subject: "build: package linux"},
	}

	want := `## Features

- **web:** add sitemap
- **BREAKING** **api:** drop legacy field

## Bug Fixes

- handle &lt;h1&gt; safely

## Build & CI

- run vet
- package linux

## Dependencies

- bump x from 1 to 2
- bump y

## Other Changes

- random note
`
	if got := render(input); got != want {
		t.Fatalf("render mismatch:\n--- got ---\n%s--- want ---\n%s", got, want)
	}
}

func TestGitRange(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}

	dir := t.TempDir()
	baseEnv := []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + dir,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=Tester",
		"GIT_AUTHOR_EMAIL=tester@example.com",
		"GIT_COMMITTER_NAME=Tester",
		"GIT_COMMITTER_EMAIL=tester@example.com",
	}

	runGit := func(extraEnv []string, args ...string) string {
		t.Helper()
		fullArgs := append([]string{"-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"}, args...)
		cmd := exec.Command("git", fullArgs...)
		cmd.Dir = dir
		cmd.Env = append(slices.Clone(baseEnv), extraEnv...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}

	runGit(nil, "init", "-q", "-b", "main")
	runGit([]string{"GIT_COMMITTER_DATE=2026-01-01T00:00:01Z", "GIT_AUTHOR_DATE=2026-01-01T00:00:01Z"},
		"commit", "--allow-empty", "-q", "-m", "feat: one")
	firstSHA := runGit(nil, "rev-parse", "HEAD")
	runGit(nil, "tag", "v0.1.0")

	runGit([]string{"GIT_COMMITTER_DATE=2026-01-01T00:00:02Z", "GIT_AUTHOR_DATE=2026-01-01T00:00:02Z"},
		"commit", "--allow-empty", "-q", "-m", "fix: two")
	runGit([]string{
		"GIT_AUTHOR_NAME=dependabot[bot]",
		"GIT_AUTHOR_EMAIL=49699333+dependabot[bot]@users.noreply.github.com",
		"GIT_COMMITTER_DATE=2026-01-01T00:00:03Z",
		"GIT_AUTHOR_DATE=2026-01-01T00:00:03Z",
	}, "commit", "--allow-empty", "-q", "-m", "chore(deps): bump z from 1 to 2")

	runGit(nil, "checkout", "-q", "-b", "side")
	runGit([]string{"GIT_COMMITTER_DATE=2026-01-01T00:00:04Z", "GIT_AUTHOR_DATE=2026-01-01T00:00:04Z"},
		"commit", "--allow-empty", "-q", "-m", "docs: three")
	runGit(nil, "checkout", "-q", "main")
	runGit([]string{"GIT_COMMITTER_DATE=2026-01-01T00:00:05Z", "GIT_AUTHOR_DATE=2026-01-01T00:00:05Z"},
		"merge", "--no-ff", "-q", "side", "-m", "Merge pull request #5 from x/y")
	runGit(nil, "tag", "v0.2.0")

	if got := previousTag(dir, "v0.2.0", "HEAD"); got != "v0.1.0" {
		t.Fatalf("previousTag(v0.2.0) = %q, want v0.1.0", got)
	}
	if got := previousTag(dir, "v0.1.0", firstSHA); got != "" {
		t.Fatalf("previousTag(first) = %q, want empty", got)
	}

	cs, err := commits(dir, "v0.1.0", "HEAD")
	if err != nil {
		t.Fatalf("commits: %v", err)
	}
	var gotSubjects []string
	for _, c := range cs {
		gotSubjects = append(gotSubjects, c.Subject)
	}
	wantSubjects := []string{"fix: two", "chore(deps): bump z from 1 to 2", "docs: three"}
	if !slices.Equal(gotSubjects, wantSubjects) {
		t.Fatalf("commits subjects = %v, want %v", gotSubjects, wantSubjects)
	}

	notes := render(cs)
	if strings.Contains(notes, "Merge pull request") || strings.Contains(notes, "#5") {
		t.Fatalf("merge commit leaked into notes:\n%s", notes)
	}
	if !strings.Contains(notes, "## Dependencies\n\n- bump z from 1 to 2") {
		t.Fatalf("dependabot commit not grouped under Dependencies:\n%s", notes)
	}
}
