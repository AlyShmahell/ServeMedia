package fetch

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alyshmahell/servemedia/src/internal/db"
	"github.com/alyshmahell/servemedia/src/internal/matchmedia"
	"github.com/alyshmahell/servemedia/src/internal/metadata"
)

type Worker struct {
	DB        *db.DB
	Store     string
	MediaRoot string
	Meta      matchmedia.Service
	Webhooks  WebhookNotifier
}

type Opts struct {
	Persist      bool
	Overwrite    bool
	ScanJobID    int64
	QueryTitle   string
	ManualSelect bool
	ScanMode     string
}

func (w *Worker) progress(ctx context.Context, jobID int64, pct int, msg string) {
	if jobID <= 0 {
		return
	}
	if pct < 0 {
		pct = 0
	}
	if pct > 99 {
		pct = 99
	}
	if w.DB != nil && mergePhaseLines("", msg) != "" {
		if job, err := w.DB.GetScanJob(ctx, jobID); err == nil && job != nil && job.Message.Valid {
			if merged := mergePhaseLines(job.Message.String, msg); merged != "" {
				msg = merged
			}
		}
	}
	_ = w.DB.UpdateScanJob(ctx, jobID, "running", pct, msg)
}

func (w *Worker) LibraryUsesStoreMetadata(ctx context.Context, libraryID int64) (bool, error) {
	if w == nil || w.DB == nil || libraryID <= 0 {
		return false, nil
	}
	var n int
	err := w.DB.SQL.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM (
			SELECT 1 FROM media_items
			WHERE library_id=? AND (
				(COALESCE(nfo_path,'') != '' AND nfo_path NOT LIKE '/%')
				OR (COALESCE(poster_path,'') != '' AND poster_path NOT LIKE '/%')
				OR (COALESCE(backdrop_path,'') != '' AND backdrop_path NOT LIKE '/%')
			)
			UNION ALL
			SELECT 1 FROM episodes e
			JOIN media_items m ON m.id = e.show_id
			WHERE m.library_id=? AND (
				(COALESCE(e.nfo_path,'') != '' AND e.nfo_path NOT LIKE '/%')
				OR (COALESCE(e.still_path,'') != '' AND e.still_path NOT LIKE '/%')
			)
			UNION ALL
			SELECT 1 FROM seasons s
			JOIN media_items m ON m.id = s.show_id
			WHERE m.library_id=? AND COALESCE(s.poster_path,'') != '' AND s.poster_path NOT LIKE '/%'
			UNION ALL
			SELECT 1 FROM library_nodes
			WHERE library_id=? AND (
				(COALESCE(poster_path,'') != '' AND poster_path NOT LIKE '/%')
				OR (COALESCE(still_path,'') != '' AND still_path NOT LIKE '/%')
			)
			LIMIT 1
		)`, libraryID, libraryID, libraryID, libraryID).Scan(&n)
	if err != nil {
		return false, err
	}
	if n > 0 || w.Store == "" {
		return n > 0, nil
	}
	meta := filepath.Join(w.Store, "metadata")
	entries, err := os.ReadDir(meta)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	return len(entries) > 0, nil
}

func (w *Worker) MatchLibrary(ctx context.Context, lib *db.Library, opts Opts) error {
	if lib == nil {
		return fmt.Errorf("missing library")
	}
	if err := w.matchAndFetch(ctx, lib, lib.Path, nil, opts); err != nil {
		return err
	}
	return w.stillsWithPrune(ctx, lib, opts)
}

func (w *Worker) libraryOwnerID(ctx context.Context, libraryID int64) int64 {
	if w == nil || w.DB == nil {
		return 0
	}
	var uid int64
	if err := w.DB.SQL.QueryRowContext(ctx, `SELECT user_id FROM libraries WHERE id = ?`, libraryID).Scan(&uid); err != nil {
		return 0
	}
	return uid
}

func (w *Worker) MatchItem(ctx context.Context, lib *db.Library, item *db.MediaItem, opts Opts) error {
	if item == nil || lib == nil {
		return fmt.Errorf("missing media item")
	}
	opts.ManualSelect = true
	if title := strings.TrimSpace(opts.QueryTitle); title != "" {
		return w.matchIngest(ctx, lib, item, title, opts)
	}
	scanPath := item.Path
	if item.Kind == "movie" {
		st, err := os.Stat(item.Path)
		if err == nil && !st.IsDir() {
			scanPath = filepath.Dir(item.Path)
		}
	}
	return w.MatchPath(ctx, lib, scanPath, item, opts)
}

func (w *Worker) matchIngest(ctx context.Context, lib *db.Library, item *db.MediaItem, title string, opts Opts) error {
	if w.Meta == nil {
		return fmt.Errorf("metadata service unavailable")
	}
	st, err := w.Meta.Status()
	if err != nil || !st.Ready {
		return fmt.Errorf("metadata service unavailable")
	}
	w.progress(ctx, opts.ScanJobID, 5, "Matching titles…")
	row := matchmedia.IngestRow{Title: title}
	if year := ingestYear(item, title); year != "" {
		row.Year = year
	}
	jobs, session, err := w.Meta.RunIngest(ctx, []matchmedia.IngestRow{row}, func(done, total int, name string) {
		w.reportRunProgress(ctx, opts.ScanJobID, done, total, name)
	})
	if err != nil {
		return err
	}
	if err := w.applyJobs(ctx, lib, jobs, item, opts, session); err != nil {
		return err
	}
	return w.extractMissingStills(ctx, lib, item, opts)
}

func ingestYear(item *db.MediaItem, title string) string {
	if _, y := metadata.ParseTitleYear(title); y > 0 {
		return strconv.Itoa(y)
	}
	if item != nil && item.Year.Valid && item.Year.Int64 > 0 {
		return strconv.FormatInt(item.Year.Int64, 10)
	}
	return ""
}

func (w *Worker) MatchPath(ctx context.Context, lib *db.Library, scanPath string, only *db.MediaItem, opts Opts) error {
	if err := w.matchAndFetch(ctx, lib, scanPath, only, opts); err != nil {
		return err
	}
	return w.extractMissingStills(ctx, lib, only, opts)
}

func (w *Worker) matchAndFetch(ctx context.Context, lib *db.Library, scanPath string, only *db.MediaItem, opts Opts) error {
	if w.Meta == nil {
		return fmt.Errorf("metadata service unavailable")
	}
	st, err := w.Meta.Status()
	if err != nil || !st.Ready {
		return fmt.Errorf("metadata service unavailable")
	}
	w.progress(ctx, opts.ScanJobID, 0, "scan 0/0")
	return w.matchPipeline(ctx, lib, scanPath, only, opts)
}

func (w *Worker) matchPipeline(ctx context.Context, lib *db.Library, scanPath string, only *db.MediaItem, opts Opts) error {
	opts = rescanSaves(opts)
	jobs, err := w.Meta.Scan(ctx, scanPath, opts.ScanMode, func(done, total int, name string) {
		w.reportRunProgress(ctx, opts.ScanJobID, done, total, name)
	})
	if err != nil {
		return err
	}
	if n := len(jobs); n > 0 {
		w.progress(ctx, opts.ScanJobID, 10, importLine(0, n, 0, 0, 0, ""))
	}
	for i := range jobs {
		if jobs[i].ID == "" {
			jobs[i].ID = matchmedia.StableID(jobs[i].Path)
		}
		jobs[i] = w.fillJobSeasonNumbers(jobs[i])
		title := changesJobTitle(jobs[i])
		if title == "" {
			title = filepath.Base(jobs[i].Path)
		}
		w.progress(ctx, opts.ScanJobID, importPct(i+1, len(jobs)), importLine(i+1, len(jobs), 0, 0, 0, title))
		if err := w.recordTreeStructure(ctx, lib, jobs[i], opts); err != nil {
			return err
		}
	}
	if changesMode(opts) && !opts.ManualSelect {
		return w.changesPipeline(ctx, lib, jobs, only, opts)
	}
	live := &liveProgress{jobID: opts.ScanJobID}
	q := newJobQueue()
	errCh := make(chan error, 1)
	go func() {
		errCh <- w.fetchQueued(ctx, lib, only, opts, "", live, q)
	}()
	var qmu sync.Mutex
	queued := map[string]string{}
	adopted := map[string]bool{}
	var adoptErr error
	noteAdopt := func(err error) {
		if err == nil {
			return
		}
		qmu.Lock()
		if adoptErr == nil {
			adoptErr = err
		}
		qmu.Unlock()
	}
	enqueue := func(j matchmedia.Job, requireFiles bool) {
		j = w.fillJobSeasonNumbers(j)
		if j.Status != "matched" || j.Match == nil {
			return
		}
		if j.ID == "" {
			j.ID = matchmedia.StableID(j.Path)
		}
		if Next(queueDecision(opts, j)) == ActionAdoptSidecar {
			qmu.Lock()
			if adopted[j.ID] {
				qmu.Unlock()
				return
			}
			adopted[j.ID] = true
			qmu.Unlock()
			noteAdopt(w.adoptFinishedSidecar(ctx, lib, j))
			return
		}
		if requireFiles && len(j.Files) == 0 {
			return
		}
		sig := jobFilesKey(j)
		qmu.Lock()
		if prev, ok := queued[j.ID]; ok && prev == sig {
			qmu.Unlock()
			return
		}
		queued[j.ID] = sig
		qmu.Unlock()
		q.push(j)
	}
	for _, j := range jobs {
		enqueue(j, true)
	}
	qmu.Lock()
	err = adoptErr
	qmu.Unlock()
	if err != nil {
		q.close()
		<-errCh
		return err
	}
	final := jobs
	if jobsNeedMatch(jobs) {
		final, err = w.Meta.Match(ctx, jobs, func(done, total int, name string) {
			live.setMatch(name, done, total)
			w.flushLive(ctx, live)
		}, func(j matchmedia.Job) {
			enqueue(j, true)
		}, nil)
		if err != nil {
			q.close()
			<-errCh
			return err
		}
	}
	for i := range final {
		final[i] = w.fillJobSeasonNumbers(final[i])
	}
	for _, j := range final {
		if j.Status != "matched" || j.Match == nil {
			continue
		}
		if j.ID == "" {
			j.ID = matchmedia.StableID(j.Path)
		}
		enqueue(j, false)
	}
	qmu.Lock()
	err = adoptErr
	fetchN := len(queued)
	qmu.Unlock()
	if err != nil {
		q.close()
		<-errCh
		return err
	}
	live.setFetchTotal(fetchN)
	w.flushLive(ctx, live)
	q.close()
	if err := <-errCh; err != nil {
		return err
	}
	for _, j := range final {
		if j.Status == "matched" && j.Match != nil {
			continue
		}
		if j.Status == "pending" || j.Status == "" {
			continue
		}
		if err := w.recordTree(ctx, lib, j, opts); err != nil {
			return err
		}
		if _, err := w.applyFinishedJob(ctx, lib, j, only, opts, ""); err != nil {
			return err
		}
	}
	return w.resolveManualFromChildren(ctx, lib)
}

func changesMode(opts Opts) bool {
	switch strings.TrimSpace(opts.ScanMode) {
	case "changes", "matchmedia-changes":
		return true
	default:
		return false
	}
}

// changesPipeline adopts sidecars MatchMedia already finished, then writes the
// rest through MatchMedia. A folded show is written while other shows are still matching.
// ServeMedia only stores the paths that come back.
func (w *Worker) changesPipeline(ctx context.Context, lib *db.Library, jobs []matchmedia.Job, only *db.MediaItem, opts Opts) error {
	live := &liveProgress{jobID: opts.ScanJobID}
	var mu sync.Mutex
	adopted := map[string]bool{}
	seen := map[string]bool{}
	var writeN int
	var toAdopt []matchmedia.Job
	for _, j := range jobs {
		if !changesTouches(j, only) {
			continue
		}
		if Next(queueDecision(opts, j)) != ActionAdoptSidecar {
			continue
		}
		id := changesJobID(j)
		if adopted[id] {
			continue
		}
		adopted[id] = true
		toAdopt = append(toAdopt, j)
	}
	for i, j := range toAdopt {
		if err := w.adoptFinishedSidecar(ctx, lib, j); err != nil {
			return err
		}
		w.progress(ctx, opts.ScanJobID, importPct(i+1, len(toAdopt)), importLine(i+1, len(toAdopt), i+1, 0, i+1, changesJobTitle(j)))
	}
	q := newJobQueue()
	errCh := make(chan error, 1)
	go func() {
		errCh <- w.writeFolded(ctx, lib, opts, live, q, &mu, adopted)
	}()
	push := func(j matchmedia.Job) {
		j = w.fillJobSeasonNumbers(j)
		id := changesJobID(j)
		mu.Lock()
		if seen[id] {
			mu.Unlock()
			return
		}
		seen[id] = true
		skip := !changesTouches(j, only) || adopted[id]
		adopt := !skip && Next(queueDecision(opts, j)) == ActionAdoptSidecar
		write := !skip && !adopt && j.Status == "matched" && j.Match != nil
		if write {
			writeN++
		}
		mu.Unlock()
		if adopt || write {
			q.push(j)
		}
	}
	final := jobs
	if jobsNeedMatch(jobs) {
		var err error
		final, err = w.Meta.Match(ctx, jobs, func(done, total int, name string) {
			live.setMatch(name, done, total)
			w.flushLive(ctx, live)
		}, nil, push)
		if err != nil {
			q.close()
			<-errCh
			return err
		}
	}
	for i := range final {
		final[i] = w.fillJobSeasonNumbers(final[i])
		push(final[i])
	}
	mu.Lock()
	n := writeN
	mu.Unlock()
	live.setFetchTotal(n)
	w.flushLive(ctx, live)
	q.close()
	if err := <-errCh; err != nil {
		return err
	}
	for _, j := range final {
		if !changesTouches(j, only) {
			continue
		}
		if j.Status == "matched" && j.Match != nil {
			continue
		}
		if j.Status == "pending" || j.Status == "" {
			continue
		}
		if err := w.recordTree(ctx, lib, j, opts); err != nil {
			return err
		}
		if _, err := w.applyFinishedJob(ctx, lib, j, only, opts, ""); err != nil {
			return err
		}
	}
	return w.resolveManualFromChildren(ctx, lib)
}

// writeFolded writes one folded show at a time. The fetch total stays unset so the match line remains.
func (w *Worker) writeFolded(ctx context.Context, lib *db.Library, opts Opts, live *liveProgress, q *jobQueue, mu *sync.Mutex, adopted map[string]bool) error {
	nfo, episode, poster, done := 0, 0, 0, 0
	for {
		j, ok := q.pop()
		if !ok {
			return nil
		}
		id := changesJobID(j)
		mu.Lock()
		already := adopted[id]
		adopt := !already && Next(queueDecision(opts, j)) == ActionAdoptSidecar
		if adopt {
			adopted[id] = true
		}
		mu.Unlock()
		if already {
			continue
		}
		if adopt {
			if err := w.adoptFinishedSidecar(ctx, lib, j); err != nil {
				return err
			}
			continue
		}
		if j.Status != "matched" || j.Match == nil {
			continue
		}
		written, _, err := w.Meta.Write(ctx, "changes", []matchmedia.Job{j}, func(_ int, _ int, job matchmedia.Job, st matchmedia.WriteStats) {
			nfo += st.TitleNFO
			episode += st.EpisodeNFO
			poster += st.Posters
			done++
			live.noteFetch(done, nfo, episode, poster, changesJobTitle(job))
			w.flushLive(ctx, live)
		})
		if err != nil {
			return err
		}
		for _, got := range written {
			if err := w.recordTree(ctx, lib, got, opts); err != nil {
				return err
			}
			if err := w.adoptFinishedSidecar(ctx, lib, got); err != nil {
				return err
			}
		}
	}
}

func changesTouches(j matchmedia.Job, only *db.MediaItem) bool {
	if only == nil {
		return true
	}
	return jobTouchesItem(j, only)
}

func changesJobID(j matchmedia.Job) string {
	if id := strings.TrimSpace(j.ID); id != "" {
		return id
	}
	return matchmedia.StableID(j.Path)
}

func changesJobTitle(j matchmedia.Job) string {
	if j.Match != nil && strings.TrimSpace(j.Match.Title) != "" {
		return strings.TrimSpace(j.Match.Title)
	}
	return strings.TrimSpace(j.Title)
}

func jobsNeedMatch(jobs []matchmedia.Job) bool {
	for _, j := range jobs {
		if j.Status == "pending" || j.Status == "error" {
			return true
		}
	}
	return false
}

type jobQueue struct {
	mu     sync.Mutex
	cond   *sync.Cond
	items  []matchmedia.Job
	closed bool
}

func newJobQueue() *jobQueue {
	q := &jobQueue{}
	q.cond = sync.NewCond(&q.mu)
	return q
}

func (q *jobQueue) push(j matchmedia.Job) {
	q.mu.Lock()
	q.items = append(q.items, j)
	q.mu.Unlock()
	q.cond.Signal()
}

func (q *jobQueue) close() {
	q.mu.Lock()
	q.closed = true
	q.mu.Unlock()
	q.cond.Signal()
}

func (q *jobQueue) pop() (matchmedia.Job, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for len(q.items) == 0 && !q.closed {
		q.cond.Wait()
	}
	if len(q.items) == 0 {
		return matchmedia.Job{}, false
	}
	j := q.items[0]
	q.items = q.items[1:]
	return j, true
}

type liveProgress struct {
	mu          sync.Mutex
	jobID       int64
	matchLine   string
	fetchLine   string
	matchDone   int
	matchTotal  int
	matching    bool
	fetchDone   int
	fetchTotal  int
	fetchNFO    int
	fetchEp     int
	fetchPoster int
	fetchTitle  string
}

func (p *liveProgress) setMatch(line string, done, total int) {
	p.mu.Lock()
	p.matchLine = line
	p.matchDone = done
	p.matchTotal = total
	p.matching = true
	p.mu.Unlock()
}

func (p *liveProgress) setFetchTotal(n int) {
	p.mu.Lock()
	p.fetchTotal = n
	p.matching = false
	if p.fetchDone > 0 {
		p.fetchLine = fetchLine(p.fetchDone, p.fetchTotal, p.fetchNFO, p.fetchEp, p.fetchPoster, p.fetchTitle)
	}
	p.mu.Unlock()
}

func (p *liveProgress) noteFetch(done, nfo, episode, poster int, title string) {
	p.mu.Lock()
	p.fetchDone = done
	p.fetchNFO = nfo
	p.fetchEp = episode
	p.fetchPoster = poster
	p.fetchTitle = title
	p.fetchLine = fetchLine(done, p.fetchTotal, nfo, episode, poster, title)
	p.mu.Unlock()
}

func (p *liveProgress) snapshot() (string, int) {
	var lines []string
	if p.matchLine != "" {
		lines = append(lines, p.matchLine)
	}
	if p.fetchLine != "" {
		lines = append(lines, p.fetchLine)
	}
	msg := strings.Join(lines, "\n")
	pct := 10
	if p.matching && p.matchTotal > 0 {
		pct = 10 + p.matchDone*70/p.matchTotal
		if pct > 80 {
			pct = 80
		}
	} else if p.fetchTotal > 0 {
		pct = 80 + p.fetchDone*19/p.fetchTotal
		if pct > 99 {
			pct = 99
		}
	} else if p.fetchDone > 0 {
		pct = 80
	}
	return msg, pct
}

func fetchLine(done, total, nfo, episode, poster int, title string) string {
	head := fmt.Sprintf("fetch %d", done)
	if total > 0 {
		head = fmt.Sprintf("fetch %d/%d", done, total)
	}
	return fmt.Sprintf("%s nfo:%d episode:%d poster:%d %s", head, nfo, episode, poster, title)
}

func importLine(done, total, nfo, episode, poster int, title string) string {
	head := fmt.Sprintf("import %d", done)
	if total > 0 {
		head = fmt.Sprintf("import %d/%d", done, total)
	}
	return fmt.Sprintf("%s nfo:%d episode:%d poster:%d %s", head, nfo, episode, poster, strings.TrimSpace(title))
}

func importPct(done, total int) int {
	pct := 10
	if total > 0 && done > 0 {
		pct = 10 + done*20/total
		if pct > 30 {
			pct = 30
		}
	}
	return pct
}

func (w *Worker) flushLive(ctx context.Context, live *liveProgress) {
	if live == nil || live.jobID == 0 {
		return
	}
	live.mu.Lock()
	defer live.mu.Unlock()
	msg, pct := live.snapshot()
	if msg == "" {
		return
	}
	w.progress(ctx, live.jobID, pct, msg)
}

func jobFilesKey(j matchmedia.Job) string {
	var b strings.Builder
	for _, f := range j.Files {
		b.WriteString(f.Path)
		b.WriteByte(0)
		b.WriteString(f.Season)
		b.WriteByte(0)
		b.WriteString(f.Episode)
		b.WriteByte('\n')
	}
	return b.String()
}

func (w *Worker) fetchQueued(ctx context.Context, lib *db.Library, only *db.MediaItem, opts Opts, session string, live *liveProgress, q *jobQueue) error {
	nfo, episode, poster, done := 0, 0, 0, 0
	seen := map[string]saveHit{}
	for {
		j, ok := q.pop()
		if !ok {
			return nil
		}
		if err := w.recordTree(ctx, lib, j, opts); err != nil {
			return err
		}
		hit, err := w.applyFinishedJob(ctx, lib, j, only, opts, session)
		if err != nil {
			return err
		}
		id := j.ID
		if id == "" {
			id = matchmedia.StableID(j.Path)
		}
		if _, ok := seen[id]; !ok {
			done++
		}
		nfo, episode, poster = foldSaveHit(nfo, episode, poster, seen, id, hit)
		title := strings.TrimSpace(j.Title)
		if j.Match != nil && strings.TrimSpace(j.Match.Title) != "" {
			title = strings.TrimSpace(j.Match.Title)
		}
		live.noteFetch(done, nfo, episode, poster, title)
		w.flushLive(ctx, live)
	}
}

func (w *Worker) applyJobs(ctx context.Context, lib *db.Library, jobs []matchmedia.Job, only *db.MediaItem, opts Opts, session string) error {
	opts = rescanSaves(opts)
	var prepared []matchmedia.Job
	for _, j := range jobs {
		if j.ID == "" {
			j.ID = matchmedia.StableID(j.Path)
		}
		if j.Status == "pending" || j.Status == "" {
			continue
		}
		if err := w.recordTree(ctx, lib, j, opts); err != nil {
			return err
		}
		prepared = append(prepared, j)
	}
	var matched []matchmedia.Job
	for _, j := range prepared {
		if j.Status == "matched" && j.Match != nil {
			matched = append(matched, j)
			continue
		}
		if _, err := w.applyFinishedJob(ctx, lib, j, only, opts, session); err != nil {
			return err
		}
	}
	total := len(matched)
	nfo, episode, poster := 0, 0, 0
	for i, j := range matched {
		hit, err := w.applyFinishedJob(ctx, lib, j, only, opts, session)
		if err != nil {
			return err
		}
		nfo += hit.nfo
		episode += hit.episode
		poster += hit.poster
		if opts.ScanJobID != 0 && total > 0 {
			title := strings.TrimSpace(j.Title)
			if j.Match != nil && strings.TrimSpace(j.Match.Title) != "" {
				title = strings.TrimSpace(j.Match.Title)
			}
			w.reportRunProgress(ctx, opts.ScanJobID, i+1, total, fetchLine(i+1, total, nfo, episode, poster, title))
		}
	}
	return w.resolveManualFromChildren(ctx, lib)
}

func fileSidecars(j matchmedia.Job, video string) (nfo, still string) {
	for _, f := range j.Files {
		if f.Path == video {
			return strings.TrimSpace(f.NFOPath), strings.TrimSpace(f.PosterPath)
		}
	}
	return "", ""
}

func rescanSaves(opts Opts) Opts {
	switch strings.TrimSpace(opts.ScanMode) {
	case "rescan", "matchmedia":
		opts.Overwrite = true
	}
	return opts
}

func (w *Worker) reportRunProgress(ctx context.Context, jobID int64, done, total int, name string) {
	if jobID == 0 {
		return
	}
	pct := 10
	if total > 0 && done > 0 {
		pct = 10 + done*70/total
		if pct > 90 {
			pct = 90
		}
	}
	msg := strings.TrimSpace(name)
	if msg == "" {
		msg = "Matching titles…"
	}
	switch {
	case strings.HasPrefix(msg, "scan ") && total > 0:
		pct = done * 10 / total
	case strings.HasPrefix(msg, "match ") && total > 0:
		pct = 10 + done*70/total
		if pct > 80 {
			pct = 80
		}
	case (strings.HasPrefix(msg, "fetch ") || strings.HasPrefix(msg, "save ") || strings.HasPrefix(msg, "import ")) && total > 0:
		pct = 80 + done*19/total
		if pct > 99 {
			pct = 99
		}
	}
	w.progress(ctx, jobID, pct, msg)
}

type saveHit struct {
	nfo, episode, poster int
}

func (w *Worker) applyFinishedJob(ctx context.Context, lib *db.Library, j matchmedia.Job, only *db.MediaItem, opts Opts, session string) (saveHit, error) {
	if only != nil && !jobTouchesItem(j, only) {
		return saveHit{}, nil
	}
	var wrote saveHit
	it, err := w.upsertFromJob(ctx, lib.ID, j, opts.Overwrite, only == nil, opts.ScanMode)
	if err != nil {
		return saveHit{}, err
	}
	if it == nil && only != nil {
		it = only
	}
	if it == nil {
		log.Printf("matchmedia job %s path %s: no library item", j.ID, j.Path)
		return wrote, nil
	}
	w.linkItemNode(ctx, lib, it, j)
	if only != nil && it.ID != only.ID && !jobTouchesItem(j, only) {
		return wrote, nil
	}
	if only == nil && it.MatchSkipped() {
		return wrote, nil
	}
	switch Next(applyDecision(opts, it, j)) {
	case ActionKeepIdentity:
		if err := w.storeSidecarIdentity(ctx, it, j); err != nil {
			return saveHit{}, err
		}
		w.restoreKeptPosters(ctx, lib, it, j)
		return wrote, nil
	case ActionSkipExtras:
		return wrote, nil
	}
	if err := w.applyJob(ctx, it, j, opts, session); err != nil {
		log.Printf("apply %s: %v", j.ID, err)
	}
	w.stampNodePoster(ctx, lib, it, j)
	w.stampSavedTree(ctx, lib, it)
	return wrote, nil
}

// foldSaveHit adds hit into the running totals. A later pass for the same id
// can raise the title NFO, episode NFO, and poster counts, and cannot lower them.
func foldSaveHit(nfo, episode, poster int, seen map[string]saveHit, id string, hit saveHit) (int, int, int) {
	if prev, ok := seen[id]; ok {
		if hit.nfo < prev.nfo {
			hit.nfo = prev.nfo
		}
		if hit.episode < prev.episode {
			hit.episode = prev.episode
		}
		if hit.poster < prev.poster {
			hit.poster = prev.poster
		}
		nfo += hit.nfo - prev.nfo
		episode += hit.episode - prev.episode
		poster += hit.poster - prev.poster
		if nfo < 0 {
			nfo = 0
		}
		if episode < 0 {
			episode = 0
		}
		if poster < 0 {
			poster = 0
		}
	} else {
		nfo += hit.nfo
		episode += hit.episode
		poster += hit.poster
	}
	seen[id] = hit
	return nfo, episode, poster
}

func (w *Worker) ApplySelect(ctx context.Context, item *db.MediaItem, provider, id string, persist bool) error {
	if item == nil {
		return fmt.Errorf("no matchmedia job for this title")
	}
	session := ""
	if item.MatchMediaSessionID.Valid {
		session = strings.TrimSpace(item.MatchMediaSessionID.String)
	}
	hint := DecodePickerSnapshot(item.MatchCandidates.String)
	if hint.Path == "" {
		hint.Path = item.Path
	}
	if hint.Title == "" {
		hint.Title = item.Title
	}
	if hint.Kind == "" {
		hint.Kind = item.Kind
	}
	jobID := ""
	if item.MatchMediaJobID.Valid {
		jobID = strings.TrimSpace(item.MatchMediaJobID.String)
	}
	if jobID != "" {
		hint.ID = jobID
	} else {
		if !JobHasPickerCandidates(hint) {
			return fmt.Errorf("no matchmedia job for this title")
		}
		hint.ID = matchmedia.StableID(hint.Path)
		if hint.ID == "" {
			return fmt.Errorf("no matchmedia job for this title")
		}
	}
	j, err := w.Meta.SelectStored(ctx, hint, provider, id)
	if err != nil {
		return err
	}
	it, err := w.upsertFromJob(ctx, item.LibraryID, j, true, false, "")
	if err != nil {
		return err
	}
	if it == nil {
		it = item
	}
	if err := w.applyJob(ctx, it, j, Opts{Persist: persist, Overwrite: true}, session); err != nil {
		return err
	}
	if fresh, err := w.DB.GetMediaItem(ctx, it.ID); err == nil && fresh != nil {
		it = fresh
	}
	return w.stampSelectNode(ctx, it, j)
}

func (w *Worker) upsertFromJob(ctx context.Context, libraryID int64, j matchmedia.Job, overwrite, keepSkipped bool, scanMode string) (*db.MediaItem, error) {
	files := expandJobFiles(j)
	kind := kindFromJob(j, files)
	itemPath := cleanMediaPath(j.Path)
	if len(files) == 0 {
		if itemPath == "" || kind != "show" {
			return nil, nil
		}
		root, err := w.DB.LibraryPath(ctx, libraryID)
		if err != nil {
			return nil, err
		}
		if root != "" && cleanMediaPath(root) == itemPath {
			return nil, nil
		}
	}
	if kind == "movie" && len(files) > 0 {
		itemPath = cleanMediaPath(files[0].Path)
	}
	if itemPath == "" && len(files) > 0 {
		itemPath = cleanMediaPath(files[0].Path)
	}
	if itemPath == "" {
		return nil, nil
	}
	title := jobTitle(j, itemPath)
	parent, err := w.findParentShow(ctx, libraryID, j, kind, itemPath)
	if err != nil {
		return nil, err
	}
	mtime := fileMtime(itemPath)
	existing, err := w.DB.GetMediaItemByPath(ctx, libraryID, itemPath)
	if err != nil {
		return nil, err
	}
	created := existing == nil
	if existing == nil {
		if err := w.ReattachMovedPath(ctx, &db.Library{ID: libraryID}, kind, itemPath); err != nil {
			return nil, err
		}
		existing, err = w.DB.GetMediaItemByPath(ctx, libraryID, itemPath)
		if err != nil {
			return nil, err
		}
		if existing != nil {
			created = false
		}
	}
	if keepSkipped && existing != nil && existing.MatchSkipped() {
		_ = w.DB.TouchMediaItemMtime(ctx, existing.ID, mtime)
		return w.DB.GetMediaItem(ctx, existing.ID)
	}
	if parent != nil && extrasShapedJob(j) {
		return w.attachExtrasToShow(ctx, libraryID, parent, j, files, itemPath)
	}
	keepMeta := existing != nil && existing.MetaID.Valid && strings.TrimSpace(existing.MetaID.String) != "" && !overwrite
	var id int64
	if keepMeta {
		id = existing.ID
		_ = w.DB.TouchMediaItemMtime(ctx, id, mtime)
	} else {
		item := db.MediaItem{
			LibraryID: libraryID,
			Kind:      kind,
			Title:     title,
			SortTitle: title,
			Path:      itemPath,
			Mtime:     mtime,
		}
		if !overwrite && existing != nil {
			item.Year = existing.Year
			item.Plot = existing.Plot
			item.PosterPath = existing.PosterPath
			item.BackdropPath = existing.BackdropPath
			item.NFOPath = existing.NFOPath
			item.Rating = existing.Rating
		}
		id, err = w.DB.UpsertMediaItem(ctx, item)
		if err != nil {
			return nil, err
		}
	}
	it, err := w.DB.GetMediaItem(ctx, id)
	if err != nil || it == nil {
		return it, err
	}
	if created && w.Webhooks != nil {
		w.Webhooks.DispatchItemAdded(ctx, w.libraryOwnerID(ctx, libraryID), it)
	}
	known := changesKnownMatched(scanMode, overwrite, existing, j.Status)
	if kind == "show" {
		if err := ingestShowFiles(ctx, w, it.ID, files); err != nil {
			return nil, err
		}
	}
	if !known {
		if err := w.nestMediaItem(ctx, libraryID, it, parent); err != nil {
			return nil, err
		}
	}
	return w.DB.GetMediaItem(ctx, it.ID)
}

func changesKnownMatched(scanMode string, overwrite bool, existing *db.MediaItem, jobStatus string) bool {
	if scanMode != "changes" || overwrite || existing == nil || jobStatus != "matched" {
		return false
	}
	if existing.MetaID.Valid && strings.TrimSpace(existing.MetaID.String) != "" {
		return true
	}
	return itemTitleNFO(existing) != ""
}

func changesSkipApply(opts Opts, it *db.MediaItem, j matchmedia.Job) bool {
	return changesKnownMatched(opts.ScanMode, opts.Overwrite, it, j.Status)
}

func (w *Worker) adoptFinishedSidecar(ctx context.Context, lib *db.Library, j matchmedia.Job) error {
	files := expandJobFiles(j)
	kind := kindFromJob(j, files)
	itemPath := sidecarItemPath(j, files, kind)
	if itemPath == "" || lib == nil {
		return nil
	}
	existing, err := w.DB.GetMediaItemByPath(ctx, lib.ID, itemPath)
	if err != nil {
		return err
	}
	if existing != nil && existing.MatchSkipped() {
		return nil
	}
	var it *db.MediaItem
	if existing != nil {
		it = existing
		if kind == "show" {
			if err := ingestShowFiles(ctx, w, it.ID, files); err != nil {
				return err
			}
		}
	} else {
		it, err = w.upsertFromJob(ctx, lib.ID, j, false, true, "changes")
		if err != nil || it == nil {
			return err
		}
	}
	w.linkItemNode(ctx, lib, it, j)
	if err := w.storeSidecarIdentity(ctx, it, j); err != nil {
		return err
	}
	w.restoreKeptPosters(ctx, lib, it, j)
	return nil
}

func sidecarItemPath(j matchmedia.Job, files []matchmedia.JobFile, kind string) string {
	itemPath := cleanMediaPath(j.Path)
	if kind == "movie" && len(files) > 0 {
		itemPath = cleanMediaPath(files[0].Path)
	}
	if itemPath == "" && len(files) > 0 {
		itemPath = cleanMediaPath(files[0].Path)
	}
	return itemPath
}

func (w *Worker) storeSidecarIdentity(ctx context.Context, it *db.MediaItem, j matchmedia.Job) error {
	if w == nil || w.DB == nil || it == nil {
		return nil
	}
	nfoFile := itemTitleNFO(it)
	if nfoFile == "" {
		nfoFile = jobTitleNFO(j)
	}
	hasMeta := it.MetaID.Valid && strings.TrimSpace(it.MetaID.String) != ""
	provider, id := "", ""
	if !hasMeta && nfoFile != "" {
		provider, id = readTitleUniqueID(nfoFile)
	}
	if !hasMeta && strings.TrimSpace(id) == "" && j.Match != nil {
		provider = strings.TrimSpace(j.Match.Provider)
		id = strings.TrimSpace(j.Match.ID)
	}
	nfo := ""
	if !it.NFOPath.Valid || strings.TrimSpace(it.NFOPath.String) == "" {
		nfo = nfoFile
	}
	poster := ""
	if storedPoster(ctx, w, it) == "" {
		poster = strings.TrimSpace(j.PosterPath)
		if poster == "" {
			poster = metadata.FolderPoster(it.Path)
		}
	}
	if nfo == "" && poster == "" && provider == "" && id == "" {
		return nil
	}
	return w.DB.UpdateMediaItemMeta(ctx, it.ID, "", 0, "", poster, "", nfo, 0, provider, id)
}

// storedPoster is the poster column. GetMediaItem fills an empty one from a season.
func storedPoster(ctx context.Context, w *Worker, it *db.MediaItem) string {
	if w == nil || w.DB == nil || it == nil {
		return ""
	}
	var poster sql.NullString
	if err := w.DB.SQL.QueryRowContext(ctx, `SELECT poster_path FROM media_items WHERE id=?`, it.ID).Scan(&poster); err != nil {
		return ""
	}
	return strings.TrimSpace(poster.String)
}

func (w *Worker) restoreKeptPosters(ctx context.Context, lib *db.Library, it *db.MediaItem, j matchmedia.Job) {
	if w == nil || w.DB == nil || it == nil {
		return
	}
	fresh, err := w.DB.GetMediaItem(ctx, it.ID)
	if err != nil || fresh == nil {
		fresh = it
	}
	w.fillEmptySeasonPosters(ctx, fresh)
	if lib == nil {
		return
	}
	w.stampNodePoster(ctx, lib, fresh, j)
	w.stampSavedTree(ctx, lib, fresh)
}

func itemTitleNFO(it *db.MediaItem) string {
	if it == nil {
		return ""
	}
	if it.NFOPath.Valid && isTitleNFOName(it.NFOPath.String) && isFile(it.NFOPath.String) {
		return strings.TrimSpace(it.NFOPath.String)
	}
	return titleNFOFile(it.Path)
}

func jobTitleNFO(j matchmedia.Job) string {
	if isTitleNFOName(j.NFOPath) && isFile(j.NFOPath) {
		return strings.TrimSpace(j.NFOPath)
	}
	return titleNFOFile(j.Path)
}

func titleNFOFile(path string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}
	dir := path
	file := filepath.Ext(path) != ""
	if st, err := os.Stat(path); err == nil {
		file = !st.IsDir()
	}
	if file {
		dir = filepath.Dir(path)
	}
	names := []string{"tvshow.nfo", "movie.nfo"}
	if file {
		names = []string{"movie.nfo", "tvshow.nfo"}
	}
	for _, name := range names {
		p := filepath.Join(dir, name)
		if isFile(p) {
			return p
		}
	}
	return ""
}

func isTitleNFOName(path string) bool {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(path)))
	return base == "movie.nfo" || base == "tvshow.nfo"
}

func isFile(path string) bool {
	st, err := os.Stat(strings.TrimSpace(path))
	return err == nil && !st.IsDir()
}

func readTitleUniqueID(path string) (provider, id string) {
	if n, err := metadata.ReadTVShowNFO(path); err == nil && n != nil {
		if provider, id = uniqueID(n.UniqueID); provider != "" {
			return provider, id
		}
	}
	if n, err := metadata.ReadMovieNFO(path); err == nil && n != nil {
		return uniqueID(n.UniqueID)
	}
	return "", ""
}

func uniqueID(n *metadata.NFOUniqueID) (provider, id string) {
	if n == nil {
		return "", ""
	}
	provider = strings.TrimSpace(n.Type)
	id = strings.TrimSpace(n.Value)
	if provider == "" || id == "" {
		return "", ""
	}
	return provider, id
}

func jobTitle(j matchmedia.Job, itemPath string) string {
	if nfo := titleNFOFile(itemPath); nfo != "" {
		if t := metadata.NFOTitle(nfo); t != "" {
			return t
		}
	}
	title := strings.TrimSpace(j.Title)
	if title == "" && j.Match != nil {
		title = strings.TrimSpace(j.Match.Title)
	}
	if title == "" {
		title = metadata.CleanEpisodeTitle(filepath.Base(itemPath))
	}
	if title == "" {
		title = filepath.Base(itemPath)
	}
	return title
}

func extrasShapedJob(j matchmedia.Job) bool {
	return strings.EqualFold(strings.TrimSpace(j.Role), "extras")
}

func (w *Worker) findParentShow(ctx context.Context, libraryID int64, j matchmedia.Job, kind, itemPath string) (*db.MediaItem, error) {
	if extrasShapedJob(j) && j.Match != nil {
		host, err := w.DB.GetMediaItemByMeta(ctx, libraryID, j.Match.Provider, j.Match.ID)
		if err != nil {
			return nil, err
		}
		if host != nil && host.Kind == "show" && filepath.Clean(host.Path) != filepath.Clean(itemPath) {
			return host, nil
		}
	}
	if p, err := w.findAncestorShow(ctx, libraryID, itemPath); err != nil || p != nil {
		return p, err
	}
	jobRoot := cleanMediaPath(j.Path)
	if jobRoot == "" {
		jobRoot = itemPath
	}
	if p, err := w.findAncestorShow(ctx, libraryID, jobRoot); err != nil || p != nil {
		return p, err
	}
	return w.findTitleSimilarShow(ctx, libraryID, j, itemPath)
}

func (w *Worker) findAncestorShow(ctx context.Context, libraryID int64, path string) (*db.MediaItem, error) {
	path = filepath.Clean(path)
	shows, err := w.DB.ListShows(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	var best *db.MediaItem
	bestLen := 0
	for i := range shows {
		show := &shows[i]
		root := filepath.Clean(show.Path)
		if root == path || !pathUnder(path, root) {
			continue
		}
		if best == nil || len(root) > bestLen {
			cp := *show
			best = &cp
			bestLen = len(root)
		}
	}
	return best, nil
}

func pathUnder(path, root string) bool {
	path = filepath.Clean(path)
	root = filepath.Clean(root)
	sep := string(os.PathSeparator)
	return path == root || strings.HasPrefix(path, root+sep)
}

func (w *Worker) findTitleSimilarShow(ctx context.Context, libraryID int64, j matchmedia.Job, itemPath string) (*db.MediaItem, error) {
	shows, err := w.DB.ListShows(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	jobPath := cleanMediaPath(j.Path)
	if jobPath == "" {
		jobPath = itemPath
	}
	jobTok := metadata.NestTokens(jobTitle(j, itemPath))
	bestScore := 0
	var best *db.MediaItem
	tie := false
	for i := range shows {
		show := &shows[i]
		if filepath.Clean(show.Path) == filepath.Clean(itemPath) {
			continue
		}
		if sameCatalog(show, j) {
			continue
		}
		if pathUnder(show.Path, jobPath) {
			continue
		}
		showParent := filepath.Dir(filepath.Clean(show.Path))
		sameParent := filepath.Dir(filepath.Clean(itemPath)) == showParent
		if jobPath != "" {
			sameParent = sameParent || filepath.Dir(filepath.Clean(jobPath)) == showParent
		}
		if !pathUnder(itemPath, show.Path) && !pathUnder(jobPath, show.Path) && !sameParent {
			continue
		}
		showTok := metadata.NestTokens(show.Title)
		if !tokensPrefix(showTok, jobTok) {
			continue
		}
		score := tokenOverlap(showTok, jobTok) + len(showTok)*10
		if score > bestScore {
			cp := *show
			best = &cp
			bestScore = score
			tie = false
		} else if score == bestScore && score > 0 {
			tie = true
		}
	}
	if tie || best == nil || bestScore <= 0 {
		return nil, nil
	}
	return best, nil
}

func sameCatalog(show *db.MediaItem, j matchmedia.Job) bool {
	if show == nil || j.Match == nil {
		return false
	}
	id := strings.TrimSpace(j.Match.ID)
	if id == "" || !show.MetaID.Valid || strings.TrimSpace(show.MetaID.String) != id {
		return false
	}
	prov := strings.TrimSpace(j.Match.Provider)
	if prov == "" || !show.MetaProvider.Valid {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(show.MetaProvider.String), prov)
}

func tokensPrefix(small, big []string) bool {
	if len(small) == 0 || len(small) >= len(big) {
		return false
	}
	for i, t := range small {
		if big[i] != t {
			return false
		}
	}
	return true
}

func tokenOverlap(a, b []string) int {
	have := map[string]bool{}
	for _, t := range a {
		have[t] = true
	}
	n := 0
	for _, t := range b {
		if have[t] {
			n++
		}
	}
	return n
}

func (w *Worker) nestMediaItem(ctx context.Context, libraryID int64, it *db.MediaItem, parent *db.MediaItem) error {
	if it == nil {
		return nil
	}
	if parent != nil && parent.ID != it.ID && !pathUnder(parent.Path, it.Path) {
		if err := w.DB.SetMediaItemParent(ctx, it.ID, parent.ID); err != nil {
			return err
		}
		it.ParentID = sql.NullInt64{Int64: parent.ID, Valid: true}
		if err := w.DB.DeleteEpisodesUnderPath(ctx, parent.ID, it.Path); err != nil {
			return err
		}
	} else if parent == nil && it.ParentID.Valid {
		cur, err := w.DB.GetMediaItem(ctx, it.ParentID.Int64)
		if err != nil {
			return err
		}
		if cur == nil || !pathUnder(it.Path, cur.Path) {
			if err := w.DB.SetMediaItemParent(ctx, it.ID, 0); err != nil {
				return err
			}
			it.ParentID = sql.NullInt64{}
		}
	}
	if it.Kind != "show" {
		return nil
	}
	items, err := w.DB.ListAllMediaItems(ctx, libraryID)
	if err != nil {
		return err
	}
	root := filepath.Clean(it.Path)
	for _, other := range items {
		if other.ID == it.ID {
			continue
		}
		if !pathUnder(other.Path, root) || filepath.Clean(other.Path) == root {
			continue
		}
		if err := w.DB.SetMediaItemParent(ctx, other.ID, it.ID); err != nil {
			return err
		}
		if err := w.DB.DeleteEpisodesUnderPath(ctx, it.ID, other.Path); err != nil {
			return err
		}
	}
	return nil
}

func (w *Worker) attachExtrasToShow(ctx context.Context, libraryID int64, host *db.MediaItem, j matchmedia.Job, files []matchmedia.JobFile, itemPath string) (*db.MediaItem, error) {
	existing, err := w.DB.GetMediaItemByPath(ctx, libraryID, itemPath)
	if err != nil {
		return nil, err
	}
	if existing != nil && existing.ID != host.ID {
		if err := w.DB.DeleteMediaItem(ctx, existing.ID); err != nil {
			return nil, err
		}
	}
	if jp := cleanMediaPath(j.Path); jp != "" && jp != cleanMediaPath(itemPath) {
		if extra, err := w.DB.GetMediaItemByPath(ctx, libraryID, jp); err == nil && extra != nil && extra.ID != host.ID {
			_ = w.DB.DeleteMediaItem(ctx, extra.ID)
		}
	}
	if err := w.dropUnnumberedShowEpisodes(ctx, host.ID, files, nil); err != nil {
		return nil, err
	}
	return w.DB.GetMediaItem(ctx, host.ID)
}

func ingestShowFiles(ctx context.Context, w *Worker, showID int64, files []matchmedia.JobFile) error {
	numbered, _ := splitJobFileNumbers(files)
	if len(numbered) > 0 {
		if err := w.IngestNumberedEpisodes(ctx, showID, numbered); err != nil {
			return err
		}
	}
	return w.dropUnnumberedShowEpisodes(ctx, showID, files, numbered)
}

func (w *Worker) dropUnnumberedShowEpisodes(ctx context.Context, showID int64, files []matchmedia.JobFile, numbered []NumberedEpisode) error {
	if w == nil || w.DB == nil || showID <= 0 {
		return nil
	}
	if err := w.DB.DeleteSeasonZeroEpisodes(ctx, showID); err != nil {
		return err
	}
	keep := map[string]bool{}
	for _, n := range numbered {
		if p := cleanMediaPath(n.Path); p != "" {
			keep[p] = true
		}
	}
	job := map[string]bool{}
	for _, f := range files {
		if p := cleanMediaPath(f.Path); p != "" {
			job[p] = true
		}
	}
	eps, err := w.DB.ListEpisodesByShow(ctx, showID)
	if err != nil {
		return err
	}
	for _, ep := range eps {
		p := filepath.Clean(ep.Path)
		if job[p] && !keep[p] {
			if err := w.DB.DeleteEpisode(ctx, ep.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

func splitJobFileNumbers(files []matchmedia.JobFile) (numbered []NumberedEpisode, loose []string) {
	for _, f := range files {
		path := cleanMediaPath(f.Path)
		if path == "" {
			continue
		}
		if season, episode, ok := jobFileNumbers(f); ok {
			numbered = append(numbered, NumberedEpisode{Path: path, Season: season, Episode: episode})
			continue
		}
		loose = append(loose, path)
	}
	return numbered, loose
}

func jobFileNumbers(f matchmedia.JobFile) (season, episode int, ok bool) {
	s, sok := parseJobInt(strings.TrimSpace(f.Season))
	e, eok := parseJobInt(strings.TrimSpace(f.Episode))
	if !sok || !eok || s <= 0 || e <= 0 {
		return 0, 0, false
	}
	return s, e, true
}

func parseJobInt(s string) (int, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0, false
	}
	return n, true
}

func expandJobFiles(j matchmedia.Job) []matchmedia.JobFile {
	var videos []matchmedia.JobFile
	for _, f := range j.Files {
		if cleanMediaPath(f.Path) == "" || !isVideoPath(f.Path) {
			continue
		}
		videos = append(videos, f)
	}
	return videos
}

func kindFromJob(j matchmedia.Job, files []matchmedia.JobFile) string {
	k := strings.ToLower(strings.TrimSpace(j.Kind))
	if k == "movie" || k == "show" {
		return k
	}
	for _, f := range files {
		if strings.TrimSpace(f.Season) != "" || strings.TrimSpace(f.Episode) != "" {
			return "show"
		}
	}
	return "movie"
}

func (w *Worker) fillJobSeasonNumbers(j matchmedia.Job) matchmedia.Job {
	if kindFromJob(j, expandJobFiles(j)) != "show" || cleanMediaPath(j.Path) == "" {
		return j
	}
	files := fillSeasonNumbers(cleanMediaPath(j.Path), j.Files)
	if filled := countFilledNumbers(j.Files, files); filled > 0 {
		log.Printf("season numbers derived from paths for %s (%d files)", j.Path, filled)
	}
	j.Files = files
	return j
}

func jobTouchesItem(j matchmedia.Job, item *db.MediaItem) bool {
	if item == nil {
		return true
	}
	if cleanMediaPath(j.Path) == "" {
		hasFile := false
		for _, f := range j.Files {
			if cleanMediaPath(f.Path) != "" {
				hasFile = true
				break
			}
		}
		if !hasFile {
			return true
		}
	}
	ip := cleanMediaPath(item.Path)
	jp := cleanMediaPath(j.Path)
	if jp == ip {
		return true
	}
	sep := string(os.PathSeparator)
	if jp != "" && strings.HasPrefix(ip, jp+sep) {
		return true
	}
	if ip != "" && strings.HasPrefix(jp, ip+sep) {
		return true
	}
	for _, f := range j.Files {
		fp := cleanMediaPath(f.Path)
		if fp == ip || (ip != "" && strings.HasPrefix(fp, ip+sep)) {
			return true
		}
	}
	return false
}

func isVideoPath(path string) bool {
	return metadata.IsVideo(filepath.Base(path))
}

func fileMtime(path string) int64 {
	st, err := os.Stat(path)
	if err != nil {
		return time.Now().Unix()
	}
	return st.ModTime().Unix()
}

func (w *Worker) applyJob(ctx context.Context, it *db.MediaItem, j matchmedia.Job, opts Opts, session string) error {
	switch Next(applyDecision(opts, it, j)) {
	case ActionParkManual:
		return w.setJobMatch(ctx, it, session, j.ID, "manual", "", j)
	case ActionMarkUnmatched:
		return w.setJobMatch(ctx, it, session, j.ID, "unmatched", "", j)
	case ActionMarkError:
		msg := strings.TrimSpace(j.Error)
		if msg == "" {
			msg = "Match failed"
		}
		return w.setJobMatch(ctx, it, session, j.ID, "error", msg, j)
	case ActionFillArt:
		return w.fillMissingArt(ctx, it, opts.Persist, session)
	case ActionApply:
		return w.applyMatched(ctx, it, j, opts.Persist, session)
	default:
		return nil
	}
}

func (w *Worker) setJobMatch(ctx context.Context, it *db.MediaItem, session, jobID, status, matchErr string, j matchmedia.Job) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		path := strings.TrimSpace(j.Path)
		if path == "" && it != nil {
			path = strings.TrimSpace(it.Path)
		}
		jobID = matchmedia.StableID(path)
		if j.ID == "" {
			j.ID = jobID
		}
	}
	if err := w.DB.SetMatchMediaMatch(ctx, it.ID, session, jobID, status, matchErr); err != nil {
		return err
	}
	raw := ""
	if status == "manual" || JobHasPickerCandidates(j) {
		raw = EncodePickerSnapshot(j)
	}
	return w.DB.SetMatchCandidates(ctx, it.ID, raw)
}

func (w *Worker) applyMatched(ctx context.Context, it *db.MediaItem, j matchmedia.Job, persist bool, session string) error {
	cand := j.Match
	if cand == nil {
		return fmt.Errorf("unmatched")
	}
	cat := matchmedia.Catalog{
		Provider: cand.Provider, ID: cand.ID, Title: cand.Title, Year: cand.Year,
		Synopsis: cand.Synopsis, Poster: cand.Poster, Attrs: cand.Attrs, Seasons: j.Catalog,
	}
	needFetch := len(j.Catalog) == 0 && strings.TrimSpace(cand.Synopsis) == "" && strings.TrimSpace(cand.Poster) == ""
	if needFetch && w.Meta != nil {
		if fetched, err := w.Meta.Catalog(session, cand.Provider, cand.ID); err == nil {
			if len(fetched.Attrs) == 0 {
				fetched.Attrs = cand.Attrs
			}
			cat = fetched
		}
	}
	if it.Kind == "show" {
		if err := w.applyShow(ctx, it, j, cat, session); err != nil {
			return err
		}
	} else {
		if err := w.applyMovie(ctx, it, j, cat, session); err != nil {
			return err
		}
	}
	return w.DB.SetMatchMediaMatch(ctx, it.ID, session, j.ID, "matched", "")
}

func (w *Worker) applyMovie(ctx context.Context, it *db.MediaItem, j matchmedia.Job, cat matchmedia.Catalog, session string) error {
	title := cat.Title
	if title == "" {
		title = it.Title
	}
	year := atoiYear(cat.Year)
	besideNFO, besidePoster := movieBesidePaths(it, ".jpg")
	var prev *metadata.MovieNFO
	if n, err := metadata.ReadMovieNFO(besideNFO); err == nil {
		prev = n
	}
	nfo := movieNFOFromCatalog(title, year, cat.Synopsis, cat.Attrs, prev)
	if err := metadata.WriteMovieNFO(besideNFO, nfo); err != nil {
		return err
	}
	poster := strings.TrimSpace(j.PosterPath)
	if p := w.writeImage(filepath.Dir(besidePoster), strings.TrimSuffix(filepath.Base(besidePoster), filepath.Ext(besidePoster)), strings.TrimSpace(cat.Poster), session); p != "" {
		poster = p
	}
	if err := w.DB.UpdateMediaItemMeta(ctx, it.ID, nfo.Title, nfo.Year, nfo.Plot, poster, "", besideNFO, metadata.NumericRating(nfo.Rating, nfo.Ratings), cat.Provider, cat.ID); err != nil {
		return err
	}
	if poster != "" {
		it.PosterPath = sql.NullString{String: poster, Valid: true}
	}
	if err := w.syncLinkedNodeFromMovieNFO(ctx, it, nfo); err != nil {
		return err
	}
	return nil
}

func (w *Worker) applyShow(ctx context.Context, it *db.MediaItem, j matchmedia.Job, cat matchmedia.Catalog, session string) error {
	title := cat.Title
	if title == "" {
		title = it.Title
	}
	year := atoiYear(cat.Year)
	besideNFO := filepath.Join(it.Path, "tvshow.nfo")
	var prev *metadata.TVShowNFO
	if n, err := metadata.ReadTVShowNFO(besideNFO); err == nil {
		prev = n
	}
	nfo := showNFOFromCatalog(title, year, cat.Synopsis, cat.Attrs, prev)
	if err := metadata.WriteTVShowNFO(besideNFO, nfo); err != nil {
		return err
	}
	poster := strings.TrimSpace(j.PosterPath)
	if p := w.writeImage(it.Path, "poster", strings.TrimSpace(cat.Poster), session); p != "" {
		poster = p
	}
	rating := metadata.NumericRating(nfo.Rating, nfo.Ratings)
	if err := w.DB.UpdateMediaItemMeta(ctx, it.ID, nfo.Title, nfo.Year, nfo.Plot, poster, "", besideNFO, rating, cat.Provider, cat.ID); err != nil {
		return err
	}
	it.Title = nfo.Title
	if poster != "" {
		it.PosterPath = sql.NullString{String: poster, Valid: true}
	}
	if err := w.syncLinkedNodeFromShowNFO(ctx, it, nfo); err != nil {
		return err
	}
	seasons, _ := w.DB.ListSeasons(ctx, it.ID)
	seasonEps := make(map[int64][]db.Episode, len(seasons))
	dirSeasons := map[string]map[int]bool{}
	for _, season := range seasons {
		eps, _ := w.DB.ListEpisodes(ctx, season.ID)
		seasonEps[season.ID] = eps
		for _, ep := range eps {
			dir := filepath.Clean(filepath.Dir(ep.Path))
			if dirSeasons[dir] == nil {
				dirSeasons[dir] = map[int]bool{}
			}
			dirSeasons[dir][season.SeasonNumber] = true
		}
	}
	showRoot := cleanMediaPath(it.Path)
	for _, season := range seasons {
		cs := cat.FindSeason(season.SeasonNumber)
		catalogSeasonTitle := ""
		plot := ""
		if cs != nil {
			catalogSeasonTitle = cs.Title
			plot = cs.Synopsis
		}
		stitle := seasonDisplayTitle(season.SeasonNumber, catalogSeasonTitle, title)
		eps := seasonEps[season.ID]
		seasonDir := ""
		if len(eps) > 0 {
			seasonDir = filepath.Dir(eps[0].Path)
		}
		flat := seasonDir == "" || cleanMediaPath(seasonDir) == showRoot
		seasonNFOPlot := ""
		// A season.nfo title and plot stay in place. The catalog fills a blank plot only.
		if seasonDir != "" {
			if p := metadata.FindSeasonNFO(seasonDir, season.SeasonNumber); p != "" {
				if n, err := metadata.ReadSeasonNFO(p); err == nil && n != nil {
					if t := strings.TrimSpace(n.Title); t != "" {
						stitle = t
					}
					seasonNFOPlot = strings.TrimSpace(n.Plot)
				}
			}
			if seasonNFOPlot != "" {
				plot = seasonNFOPlot
			}
			if !flat {
				writeSeasonSidecar(seasonDir, stitle, plot)
			}
		}
		seasonPoster := ""
		if !flat && cs != nil {
			seasonPoster = w.writeImage(seasonDir, "poster", strings.TrimSpace(cs.Poster), session)
		}
		if seasonPoster == "" && seasonDir != "" {
			seasonPoster = metadata.FolderPoster(seasonDir)
		}
		if seasonPoster == "" && emptyPath(season.PosterPath) {
			seasonPoster = strings.TrimSpace(it.PosterPath.String)
		}
		_ = w.DB.UpdateSeasonMeta(ctx, season.ID, stitle, plot, seasonPoster, cat.Provider, cat.ID)
		if !flat && seasonDir != "" && len(dirSeasons[filepath.Clean(seasonDir)]) == 1 {
			w.stampSeasonNode(ctx, it, seasonDir, stitle, plot, seasonNFOPlot)
		}
		for _, ep := range eps {
			ce := resolveCatalogEpisode(cat, season.SeasonNumber, ep.EpisodeNumber, ep.Path)
			nfoPath, still := fileSidecars(j, ep.Path)
			if ce != nil {
				base := strings.TrimSuffix(filepath.Base(ep.Path), filepath.Ext(ep.Path))
				if p := w.writeImage(filepath.Dir(ep.Path), base+"-thumb", strings.TrimSpace(ce.Poster), session); p != "" {
					still = p
				}
			}
			w.applyEpisode(ctx, it, &season, &ep, ce, nfoPath, still)
		}
	}
	return nil
}

func (w *Worker) stampSeasonNode(ctx context.Context, it *db.MediaItem, seasonDir, title, catalogPlot, seasonNFOPlot string) {
	if w == nil || w.DB == nil || it == nil {
		return
	}
	libPath, err := w.DB.LibraryPath(ctx, it.LibraryID)
	if err != nil || strings.TrimSpace(libPath) == "" {
		return
	}
	rel, err := relWithin(libPath, seasonDir)
	if err != nil || rel == "" {
		return
	}
	nodeID, err := w.DB.NodeIDByRel(ctx, it.LibraryID, rel)
	if err != nil || nodeID == 0 {
		return
	}
	plot := catalogPlot
	if p := strings.TrimSpace(seasonNFOPlot); p != "" {
		plot = p
	}
	var titlePtr *string
	if t := strings.TrimSpace(title); t != "" {
		titlePtr = &t
	}
	var plotPtr *string
	if strings.TrimSpace(plot) != "" {
		plotPtr = &plot
	}
	if titlePtr == nil && plotPtr == nil {
		return
	}
	_ = w.DB.SetNodeDisplay(ctx, nodeID, false, titlePtr, plotPtr)
}

func writeSeasonSidecar(dir, title, plot string) {
	dir = strings.TrimSpace(dir)
	title = strings.TrimSpace(title)
	if dir == "" || dir == "." || title == "" {
		return
	}
	path := filepath.Join(dir, "season.nfo")
	nfo := metadata.SeasonNFO{Title: title, Plot: plot}
	if prev, err := metadata.ReadSeasonNFO(path); err == nil && prev != nil {
		nfo = *prev
		nfo.Title = title
		if strings.TrimSpace(nfo.Plot) == "" {
			nfo.Plot = strings.TrimSpace(plot)
		}
	}
	if err := metadata.WriteSeasonNFO(path, nfo); err != nil {
		log.Printf("season nfo %s: %v", path, err)
	}
}

func episodeBesideNFO(video string) string {
	video = cleanMediaPath(video)
	if video == "" {
		return ""
	}
	base := strings.TrimSuffix(filepath.Base(video), filepath.Ext(video))
	if base == "" || base == "." || base == string(filepath.Separator) {
		return ""
	}
	return filepath.Join(filepath.Dir(video), base+".nfo")
}

func catalogSeasonPosterURL(cat matchmedia.Catalog) string {
	if s := cat.FindSeason(1); s != nil {
		if u := strings.TrimSpace(s.Poster); u != "" {
			return u
		}
	}
	var s0 string
	for i := range cat.Seasons {
		u := strings.TrimSpace(cat.Seasons[i].Poster)
		if u == "" {
			continue
		}
		n := atoiYear(cat.Seasons[i].Number)
		if n == 1 {
			return u
		}
		if n == 0 {
			if s0 == "" {
				s0 = u
			}
			continue
		}
		return u
	}
	return s0
}

func (w *Worker) applyEpisode(ctx context.Context, show *db.MediaItem, season *db.Season, ep *db.Episode, ce *matchmedia.Episode, nfoPath, stillPath string) {
	filenameTitle := episodeDisplayTitle(ep.Path, ep.EpisodeNumber, nil)
	catalogTitle := ""
	if ce != nil {
		catalogTitle = strings.TrimSpace(ce.Title)
	}
	existing := strings.TrimSpace(ep.Title.String)
	beside := episodeBesideNFO(ep.Path)
	var prev *metadata.EpisodeNFO
	if beside != "" {
		if n, err := metadata.ReadEpisodeNFO(beside); err == nil {
			prev = n
		}
	}
	nfoTitle := ""
	if prev != nil {
		nfoTitle = strings.TrimSpace(prev.Title)
	}
	title := nfoTitle
	if title == "" {
		title = catalogTitle
		if title == "" || strings.EqualFold(title, filenameTitle) {
			if existing != "" {
				title = existing
			} else if title == "" {
				title = filenameTitle
			}
		}
	}
	plot := ""
	if ce != nil {
		plot = ce.Synopsis
	}
	epNFO := episodeNFOFromCatalog(title, season.SeasonNumber, ep.EpisodeNumber, ce, prev)
	if beside != "" {
		if err := metadata.WriteEpisodeNFO(beside, epNFO); err != nil {
			log.Printf("episode nfo %s: %v", beside, err)
			if !filepath.IsAbs(nfoPath) {
				nfoPath = ""
			}
		} else {
			nfoPath = beside
		}
	} else if !filepath.IsAbs(nfoPath) {
		nfoPath = ""
	}
	if !filepath.IsAbs(strings.TrimSpace(stillPath)) {
		stillPath = ""
	}
	if epNFO.Plot != "" {
		plot = epNFO.Plot
	}
	prov, pid := "", ""
	if show.MetaProvider.Valid {
		prov = show.MetaProvider.String
	}
	if show.MetaID.Valid {
		pid = show.MetaID.String
	}
	_ = w.DB.UpdateEpisodeMeta(ctx, ep.ID, title, plot, stillPath, nfoPath, prov, pid)
}

func emptyPath(ns sql.NullString) bool {
	return !ns.Valid || strings.TrimSpace(ns.String) == ""
}

func catalogSessions(it *db.MediaItem, jobSession string) []string {
	seen := map[string]bool{}
	var out []string
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			return
		}
		seen[s] = true
		out = append(out, s)
	}
	if it != nil && it.MatchMediaSessionID.Valid {
		add(it.MatchMediaSessionID.String)
	}
	add(jobSession)
	if len(out) == 0 {
		out = append(out, "")
	}
	return out
}

func (w *Worker) fillMissingArt(ctx context.Context, it *db.MediaItem, persist bool, session string) error {
	if it == nil || !it.MetaProvider.Valid || !it.MetaID.Valid {
		return nil
	}
	provider := strings.TrimSpace(it.MetaProvider.String)
	metaID := strings.TrimSpace(it.MetaID.String)
	var cat matchmedia.Catalog
	usedSess := ""
	gotCat := false
	if w.Meta != nil {
		for _, sess := range catalogSessions(it, session) {
			c, err := w.Meta.Catalog(sess, provider, metaID)
			if err != nil {
				log.Printf("catalog %s/%s session %s: %v", provider, metaID, sess, err)
				continue
			}
			cat = c
			usedSess = sess
			gotCat = true
			break
		}
	}
	if gotCat {
		switch it.Kind {
		case "movie":
			w.fillMissingMoviePoster(ctx, it, cat, persist, usedSess)
		case "show":
			w.fillMissingShowPosters(ctx, it, cat, persist, usedSess)
			seasons, _ := w.DB.ListSeasons(ctx, it.ID)
			for _, season := range seasons {
				eps, _ := w.DB.ListEpisodes(ctx, season.ID)
				for i := range eps {
					if eps[i].StillPath.Valid && eps[i].StillPath.String != "" {
						continue
					}
					ce := resolveCatalogEpisode(cat, season.SeasonNumber, eps[i].EpisodeNumber, eps[i].Path)
					w.applyEpisode(ctx, it, &season, &eps[i], ce, "", "")
				}
			}
		}
	}
	if got, err := w.DB.GetMediaItem(ctx, it.ID); err == nil && got != nil {
		it.PosterPath = got.PosterPath
	}
	if emptyPath(it.PosterPath) {
		w.installLocalCatalogPoster(ctx, it, persist)
	}
	if it.Kind == "show" {
		w.fillEmptySeasonPosters(ctx, it)
	}
	return nil
}

// fillEmptySeasonPosters points seasons that have no artwork at the show poster.
// The file is shared; a later season-specific image replaces it.
func (w *Worker) fillEmptySeasonPosters(ctx context.Context, it *db.MediaItem) {
	if w == nil || w.DB == nil || it == nil || emptyPath(it.PosterPath) {
		return
	}
	showPoster := strings.TrimSpace(it.PosterPath.String)
	seasons, err := w.DB.ListSeasons(ctx, it.ID)
	if err != nil {
		return
	}
	for _, season := range seasons {
		if !emptyPath(season.PosterPath) {
			continue
		}
		_ = w.DB.UpdateSeasonMeta(ctx, season.ID, "", "", showPoster, "", "")
	}
}

func libraryPosterDest(it *db.MediaItem, ext string) string {
	if it == nil {
		return ""
	}
	if ext == "" {
		ext = ".jpg"
	}
	if it.Kind == "show" {
		return filepath.Join(it.Path, "poster"+ext)
	}
	_, poster := movieBesidePaths(it, ext)
	return poster
}

func matchmediaCatalogRoot(store string) string {
	return filepath.Join(filepath.Dir(store), "matchmedia", "catalog")
}

func findLocalCatalogPoster(store, provider, id string) string {
	provider = strings.TrimSpace(provider)
	id = strings.TrimSpace(id)
	if provider == "" || id == "" {
		return ""
	}
	ents, err := os.ReadDir(matchmediaCatalogRoot(store))
	if err != nil {
		return ""
	}
	prefix := "[" + provider + "-" + id + "]"
	for _, e := range ents {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), prefix) {
			continue
		}
		dir := filepath.Join(matchmediaCatalogRoot(store), e.Name())
		for _, name := range []string{"poster.jpg", "poster.png", "poster.webp"} {
			p := filepath.Join(dir, name)
			st, err := os.Stat(p)
			if err == nil && st.Size() > 0 {
				return p
			}
		}
	}
	return ""
}

func (w *Worker) installLocalCatalogPoster(ctx context.Context, it *db.MediaItem, persist bool) {
	if it == nil || !emptyPath(it.PosterPath) {
		return
	}
	prov, pid := "", ""
	if it.MetaProvider.Valid {
		prov = it.MetaProvider.String
	}
	if it.MetaID.Valid {
		pid = it.MetaID.String
	}
	src := findLocalCatalogPoster(w.Store, prov, pid)
	if src == "" {
		return
	}
	title := it.Title
	year := 0
	if it.Year.Valid {
		year = int(it.Year.Int64)
	}
	dst := libraryPosterDest(it, filepath.Ext(src))
	if err := metadata.CopyFile(src, dst); err != nil {
		log.Printf("copy catalog poster %s: %v", src, err)
		return
	}
	nfoRel := ""
	if it.NFOPath.Valid {
		nfoRel = it.NFOPath.String
	}
	if err := w.DB.UpdateMediaItemMeta(ctx, it.ID, title, year, "", dst, "", nfoRel, 0, prov, pid); err != nil {
		log.Printf("store catalog poster %s: %v", dst, err)
		return
	}
	it.PosterPath = sql.NullString{String: dst, Valid: true}
	_ = persist
}

func (w *Worker) fillMissingMoviePoster(ctx context.Context, it *db.MediaItem, cat matchmedia.Catalog, persist bool, session string) {
	if !emptyPath(it.PosterPath) {
		return
	}
	title := strings.TrimSpace(cat.Title)
	if title == "" {
		title = it.Title
	}
	year := atoiYear(cat.Year)
	if year == 0 && it.Year.Valid {
		year = int(it.Year.Int64)
	}
	dest := libraryPosterDest(it, ".jpg")
	p := w.writeImage(filepath.Dir(dest), strings.TrimSuffix(filepath.Base(dest), filepath.Ext(dest)), strings.TrimSpace(cat.Poster), session)
	if p == "" {
		return
	}
	nfoRel := ""
	if it.NFOPath.Valid {
		nfoRel = it.NFOPath.String
	}
	_ = persist
	_ = w.DB.UpdateMediaItemMeta(ctx, it.ID, title, year, cat.Synopsis, p, "", nfoRel, metadata.ParseRating(cat.Attrs["rating"]), cat.Provider, cat.ID)
}

func (w *Worker) fillMissingShowPosters(ctx context.Context, it *db.MediaItem, cat matchmedia.Catalog, persist bool, session string) {
	title := strings.TrimSpace(cat.Title)
	if title == "" {
		title = it.Title
	}
	year := atoiYear(cat.Year)
	if year == 0 && it.Year.Valid {
		year = int(it.Year.Int64)
	}
	nfoRel := ""
	if it.NFOPath.Valid {
		nfoRel = it.NFOPath.String
	}
	if emptyPath(it.PosterPath) {
		dest := libraryPosterDest(it, ".jpg")
		stem := strings.TrimSuffix(filepath.Base(dest), filepath.Ext(dest))
		p := w.writeImage(filepath.Dir(dest), stem, strings.TrimSpace(cat.Poster), session)
		if p == "" {
			p = w.writeImage(filepath.Dir(dest), stem, catalogSeasonPosterURL(cat), session)
		}
		if p != "" {
			_ = w.DB.UpdateMediaItemMeta(ctx, it.ID, title, year, cat.Synopsis, p, "", nfoRel, metadata.ParseRating(cat.Attrs["rating"]), cat.Provider, cat.ID)
			it.PosterPath = sql.NullString{String: p, Valid: true}
		}
	}
	_ = persist
}

func (w *Worker) writeImage(dir, baseName, imageURL, session string) string {
	if imageURL == "" || dir == "" || w.Meta == nil {
		return ""
	}
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		img, ext, err := w.Meta.DownloadURL(imageURL, session)
		if err != nil {
			lastErr = err
			if attempt < 2 {
				time.Sleep(150 * time.Millisecond)
			}
			continue
		}
		if ext == "" {
			ext = ".jpg"
		}
		path, err := metadata.WriteBytesBesideDir(dir, baseName+ext, img)
		if err != nil {
			lastErr = err
			return ""
		}
		return path
	}
	if lastErr != nil {
		log.Printf("writeImage %s: %v", imageURL, lastErr)
	}
	return ""
}

func seasonDisplayTitle(seasonNum int, catalogTitle, showTitle string) string {
	def := fmt.Sprintf("Season %d", seasonNum)
	if seasonNum == 0 {
		def = "Specials"
	}
	ct := strings.TrimSpace(catalogTitle)
	if ct == "" || strings.EqualFold(ct, strings.TrimSpace(showTitle)) {
		return def
	}
	return ct
}

func episodeDisplayTitle(path string, epNum int, ce *matchmedia.Episode) string {
	if ce != nil {
		if t := strings.TrimSpace(ce.Title); t != "" {
			return t
		}
	}
	cleaned := metadata.CleanEpisodeTitle(filepath.Base(path))
	if isMeaningfulEpisodeTitle(cleaned) {
		return cleaned
	}
	return fmt.Sprintf("Episode %d", epNum)
}

func isMeaningfulEpisodeTitle(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	low := strings.ToLower(s)
	if strings.HasPrefix(low, "episode ") {
		if _, err := strconv.Atoi(strings.TrimSpace(low[len("episode "):])); err == nil {
			return false
		}
	}
	if _, err := strconv.Atoi(s); err == nil {
		return false
	}
	return !bareEpisodeCode(s)
}

func bareEpisodeCode(s string) bool {
	s = strings.ToLower(strings.ReplaceAll(strings.TrimSpace(s), " ", ""))
	if len(s) < 4 || s[0] != 's' {
		return false
	}
	i := 1
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i == 1 || i >= len(s) || s[i] != 'e' {
		return false
	}
	i++
	start := i
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return start < i && i == len(s)
}

func resolveCatalogEpisode(cat matchmedia.Catalog, seasonNum, epNum int, filePath string) *matchmedia.Episode {
	if titled := findSpecialsCatalogEpisode(cat, filePath); titled != nil {
		return titled
	}
	ce := cat.FindEpisode(seasonNum, epNum)
	if ce == nil {
		return nil
	}
	if seasonNum != 0 {
		return ce
	}
	cleaned := metadata.CleanEpisodeTitle(filepath.Base(filePath))
	if isMeaningfulEpisodeTitle(cleaned) && strings.TrimSpace(ce.Title) != "" &&
		metadata.AliasKey(ce.Title) != metadata.AliasKey(cleaned) {
		return nil
	}
	return ce
}

func findSpecialsCatalogEpisode(cat matchmedia.Catalog, filePath string) *matchmedia.Episode {
	want := metadata.AliasKey(metadata.CleanEpisodeTitle(filepath.Base(filePath)))
	if want == "" {
		return nil
	}
	for i := range cat.Seasons {
		s := &cat.Seasons[i]
		if !catalogSeasonIsSpecials(s) {
			continue
		}
		for j := range s.Episodes {
			if metadata.AliasKey(s.Episodes[j].Title) == want {
				return &s.Episodes[j]
			}
		}
	}
	return nil
}

func catalogSeasonIsSpecials(s *matchmedia.Season) bool {
	if s == nil {
		return false
	}
	n := strings.TrimSpace(s.Number)
	if n == "" || strings.EqualFold(n, "specials") || strings.EqualFold(n, "special") || strings.EqualFold(n, "ova") {
		return true
	}
	parsed, err := strconv.Atoi(n)
	return err == nil && parsed == 0
}

func atoiYear(s string) int {
	s = strings.TrimSpace(s)
	if len(s) >= 4 {
		var n int
		_, _ = fmt.Sscanf(s[:4], "%d", &n)
		return n
	}
	var n int
	_, _ = fmt.Sscanf(s, "%d", &n)
	return n
}
