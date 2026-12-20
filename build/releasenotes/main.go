// Command releasenotes prints Markdown release notes: the titles of the
// commits since the previous release tag, grouped by Conventional Commit
// type, with Dependabot updates in one group. Merge commits and pull
// request numbers are left out.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
)

type commit struct {
	Author  string
	Email   string
	Subject string
}

type groupSpec struct {
	key   string
	title string
}

var groupOrder = []groupSpec{
	{key: "feat", title: "Features"},
	{key: "fix", title: "Bug Fixes"},
	{key: "perf", title: "Performance"},
	{key: "refactor", title: "Refactoring"},
	{key: "docs", title: "Documentation"},
	{key: "test", title: "Tests"},
	{key: "build", title: "Build & CI"},
	{key: "chore", title: "Chores"},
	{key: "revert", title: "Reverts"},
	{key: "deps", title: "Dependencies"},
	{key: "other", title: "Other Changes"},
}

var (
	prSuffixRE = regexp.MustCompile(`\s*\(#\d+\)$`)
	convRE     = regexp.MustCompile(`^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$`)
	angleEsc   = strings.NewReplacer("<", "&lt;", ">", "&gt;")
)

func main() {
	tag := flag.String("tag", "", "release tag being published (e.g. v0.3.9)")
	rev := flag.String("rev", "HEAD", "target git revision")
	outPath := flag.String("o", "", "output file path (default stdout)")
	flag.Parse()

	if strings.TrimSpace(*tag) == "" {
		_, _ = fmt.Fprintln(os.Stderr, "usage: releasenotes -tag <tag> [-rev <rev>] [-o <file>]")
		os.Exit(2)
	}

	prev := previousTag(".", *tag, *rev)
	cs, err := commits(".", prev, *rev)
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "releasenotes: %v\n", err)
		os.Exit(1)
	}
	notes := render(cs)

	if *outPath != "" {
		if err := os.WriteFile(*outPath, []byte(notes), 0o644); err != nil {
			_, _ = fmt.Fprintf(os.Stderr, "releasenotes: %v\n", err)
			os.Exit(1)
		}
		return
	}
	if _, err := os.Stdout.WriteString(notes); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "releasenotes: %v\n", err)
		os.Exit(1)
	}
}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return "", fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, msg)
		}
		return "", fmt.Errorf("git %s: %w", strings.Join(args, " "), err)
	}
	return strings.TrimSpace(stdout.String()), nil
}

func previousTag(dir, tag, rev string) string {
	out, err := git(dir, "describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "--exclude", tag, rev)
	if err != nil {
		return ""
	}
	return out
}

func commits(dir, prev, rev string) ([]commit, error) {
	rng := rev
	if prev != "" {
		rng = prev + ".." + rev
	}
	out, err := git(dir, "log", "--no-merges", "--reverse", "--format=%an%x1f%ae%x1f%s", rng)
	if err != nil {
		return nil, err
	}
	if out == "" {
		return nil, nil
	}
	var cs []commit
	for _, line := range strings.Split(out, "\n") {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\x1f", 3)
		if len(parts) != 3 {
			continue
		}
		cs = append(cs, commit{
			Author:  parts[0],
			Email:   parts[1],
			Subject: parts[2],
		})
	}
	return cs, nil
}

func render(cs []commit) string {
	grouped := make(map[string][]string, len(groupOrder))
	seen := make(map[string]map[string]bool, len(groupOrder))

	add := func(key, text string) {
		text = angleEsc.Replace(text)
		if seen[key] == nil {
			seen[key] = make(map[string]bool)
		}
		if seen[key][text] {
			return
		}
		seen[key][text] = true
		grouped[key] = append(grouped[key], text)
	}

	for _, c := range cs {
		subj := strings.TrimSpace(prSuffixRE.ReplaceAllString(strings.TrimSpace(c.Subject), ""))
		if subj == "" {
			continue
		}
		isDependabot := strings.Contains(strings.ToLower(c.Author), "dependabot") ||
			strings.Contains(strings.ToLower(c.Email), "dependabot")

		m := convRE.FindStringSubmatch(subj)
		if m == nil {
			if isDependabot {
				add("deps", subj)
			} else {
				add("other", subj)
			}
			continue
		}

		typ := strings.ToLower(m[1])
		scope := strings.TrimSpace(m[2])
		breaking := m[3] == "!"
		desc := strings.TrimSpace(m[4])
		scopeLower := strings.ToLower(scope)

		if isDependabot || scopeLower == "deps" || scopeLower == "deps-dev" {
			add("deps", desc)
			continue
		}

		var key string
		switch typ {
		case "feat", "fix", "perf", "refactor", "docs", "test", "chore", "revert":
			key = typ
		case "build", "ci":
			key = "build"
		default:
			key = "other"
		}

		text := desc
		if scope != "" {
			text = "**" + scope + ":** " + desc
		}
		if breaking {
			text = "**BREAKING** " + text
		}
		add(key, text)
	}

	var b strings.Builder
	for _, g := range groupOrder {
		items := grouped[g.key]
		if len(items) == 0 {
			continue
		}
		b.WriteString("## ")
		b.WriteString(g.title)
		b.WriteString("\n\n")
		for _, item := range items {
			b.WriteString("- ")
			b.WriteString(item)
			b.WriteByte('\n')
		}
		b.WriteByte('\n')
	}

	out := strings.TrimRight(b.String(), "\n")
	if out == "" {
		return "No changes.\n"
	}
	return out + "\n"
}
