"""Refit Climb's rank outlook (Engine.rankOutlook: OUTLOOK_DRIFT, OUTLOOK_STEP, OUTLOOK_BAND) on Season 2.

The outlook guesses where a player's badge lands after 20 / 50 / 100 more ranked games:

    steps per game = DRIFT + STEP * (2 * wr - 1),   wr = (wins + K/2) / (n + K) over the last N ranked games

(N = 40, K = 20, unchanged here). A "step" is one division on the ladder (Engine.ladder: tier * 6 + subrank).

Data: deadlock-api's public data lake (data.deadlock-api.com, match_player Parquet files), not the API, so it
does not spend the ~200 requests/hour the app shares. Only six small columns are read, one file at a time, and
each file's rows are cached to model/.cache/outlook/ (resumable: the PC can power off mid-run). One API request
(/v1/assets/ranked-seasons) finds the Season 2 rank interval and its start.

Method (same as the 2026-11-08 Season 1 backtest in the engine.js comment above OUTLOOK_N):
  - Season 2 ranked games (rank_interval = 2), placement games (badge 0) dropped, per player, oldest first.
  - Anchors every STRIDE games once a player has RANK_FC_MIN (15) games; target = ladder steps moved over the
    next g games. Each player weighs the same at each horizon, so grinders don't own the fit.
  - DRIFT and STEP by weighted least squares on the steps moved (weight g^-1 on top, since the spread grows
    with g like a random walk), FOLDS-fold cross-validated by player: every player is scored by a fit that
    never saw them (the Season 1 study did leave-one-player-out on 27 players; with thousands, k folds is the
    same idea at a sane cost).
  - Compared, out of fold, by mean absolute error in steps: "no change", the Season 1 constants, the refit.
  - OUTLOOK_BAND: the 20th and 80th percentile of the out-of-fold misses (the middle 60%), per horizon.
  - The same fit at 50 games, split by how far into the season the player was (PHASES). 'adopt' is true only if
    win rate still predicts (STEP >= MIN_STEP) in every phase; otherwise the engine keeps its constants.

First run, 2026-12-11: 261,287 Season 2 players with 15+ ranked games. Pooled refit DRIFT 0.047, STEP 0.0666,
but STEP falls to 0.004 after a player's 80th game while everyone keeps climbing ~0.03 steps a game (the
season-start climb out of capped placements), so adopt = false and the Season 1 constants stay (#12).

    model/.venv/Scripts/python -I model/outlook.py            # prints the fit + writes model/outlook_out.json
"""
import argparse, datetime as dt, glob, json, os, time, urllib.request

import duckdb
import numpy as np

LAKE = 'https://data.deadlock-api.com'
API = 'https://api.deadlock-api.com'
UA = {'User-Agent': 'climb-model/1 (personal Deadlock tracker)'}
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, '.cache', 'outlook')

OUTLOOK_N, OUTLOOK_K = 40, 20            # the window and the pull toward 50%: kept, only DRIFT/STEP/BAND refit
RANK_FC_MIN = 15                         # fewest games before the app shows an outlook
HORIZONS = [20, 50, 100]                 # Engine.RANK_PROJ_AT
STRIDE = 5                               # one anchor every 5 games: neighbours overlap 35 of 40 games already
FOLDS = 10
MIN_PLAYERS = 100                        # issue #12: refit only with at least 100 Season 2 players
OLD = (0.0345, 0.0921)                   # the Season 1 constants
LADDER_MIN, LADDER_MAX = 7, 72           # Initiate 1 .. Eternus 6, as rankOutlook clamps
PHASES = [('games 15-39', 0, 40), ('games 40-79', 40, 80), ('games 80+', 80, 10 ** 9)]   # games into Season 2
MIN_STEP = 0.02     # below this, 20 points of win rate (x = 0.4) move a player under 0.4 steps per 50 games: noise
PAUSE_S = 2                             # between lake files: be a polite client of the shared host


def get_json(url):
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60))


def ladder(b):
    return (b // 10) * 6 + (b % 10)


def season2():
    os.makedirs(CACHE, exist_ok=True)
    p = os.path.join(CACHE, 'ranked_seasons.json')
    if not os.path.exists(p):
        json.dump(get_json(API + '/v1/assets/ranked-seasons'), open(p, 'w'))
    seasons = json.load(open(p))
    s2 = [i for s in seasons if s.get('name') == 'Beta Season 2' for i in s['intervals']][0]
    return s2['interval'], s2['start_timestamp']


def fetch(interval, since):
    """Cache Season 2 ranked rows (account, time, match, won, badge) per lake file. Returns local parquet paths."""
    man = get_json(LAKE + '/v1/manifest.json')
    files = [f for f in man['tables']['match_player']['files'] if f.get('max_start_time', since) >= since]   # deltas carry no time range: always new
    con = duckdb.connect()
    con.execute('INSTALL httpfs; LOAD httpfs;')
    out = []
    for n, f in enumerate(files):
        local = os.path.join(CACHE, f['key'].replace('/', '_'))
        out.append(local)
        if os.path.exists(local):
            continue
        t0 = time.time()
        tmp = local + '.part'
        con.execute(f"""COPY (
            SELECT account_id AS a, epoch(start_time)::BIGINT AS t, match_id AS m, won::INT AS w,
                   player_rank_initial_display_rank AS b
            FROM read_parquet('{LAKE}/{f['key']}')
            WHERE match_mode = 'Ranked' AND game_mode = 'Normal' AND rank_interval = {interval}
          ) TO '{tmp.replace(os.sep, '/')}' (FORMAT parquet)""")
        os.replace(tmp, local)
        print(f'file {n + 1}/{len(files)} {f["key"].split("/")[-1]} ({time.time() - t0:.0f}s)', flush=True)
        time.sleep(PAUSE_S)
    return out


def anchors(paths):
    """-> per horizon: arrays (player, x = 2wr - 1, steps moved, L0); per horizon: each anchor's games into the
    season (i + 1); player counts."""
    con = duckdb.connect()
    rows = con.execute(f"""
        SELECT a, w, b FROM (SELECT DISTINCT a, t, m, w, b FROM read_parquet({[p.replace(os.sep, '/') for p in paths]}))
        WHERE b > 0 ORDER BY a, t, m""").fetchnumpy()
    a, w, b = rows['a'], rows['w'].astype(float), rows['b'].astype(int)
    cut = np.flatnonzero(np.diff(a)) + 1
    starts, ends = np.r_[0, cut], np.r_[cut, len(a)]
    games = ends - starts
    data = {g: ([], [], [], []) for g in HORIZONS}
    into = {g: [] for g in HORIZONS}
    for pid, (s, e) in enumerate(zip(starts, ends)):
        n = e - s
        if n < RANK_FC_MIN + HORIZONS[0]:
            continue
        L = np.array([ladder(x) for x in b[s:e]])
        cw = np.r_[0, np.cumsum(w[s:e])]
        for i in range(RANK_FC_MIN - 1, n, STRIDE):            # i = the "now" game (its entering badge is today)
            lo = max(0, i + 1 - OUTLOOK_N)
            k = i + 1 - lo
            wr = (cw[i + 1] - cw[lo] + OUTLOOK_K / 2) / (k + OUTLOOK_K)
            for g in HORIZONS:
                if i + g < n:
                    P, X, Y, Z = data[g]
                    P.append(pid); X.append(2 * wr - 1); Y.append(L[i + g] - L[i]); Z.append(L[i]); into[g].append(i + 1)
    data = {g: tuple(np.array(v) for v in data[g]) for g in HORIZONS}
    return data, {g: np.array(into[g]) for g in HORIZONS}, {'players_15': int((games >= RANK_FC_MIN).sum()), 'players_any': int(len(games)),
                  'games': int(len(a)), **{f'players_h{g}': int(len(np.unique(data[g][0]))) for g in HORIZONS}}


def weights(P):
    """Each player sums to 1 at a horizon."""
    _, inv, cnt = np.unique(P, return_inverse=True, return_counts=True)
    return 1.0 / cnt[inv]


def fit(data, keep):
    """Weighted least squares: steps moved ~ g * (DRIFT + STEP * x), on the players where keep(P) is True."""
    A, y, wt = [], [], []
    for g, (P, X, Y, _) in data.items():
        m = keep(P)
        A.append(np.c_[np.full(m.sum(), g), g * X[m]]); y.append(Y[m]); wt.append(weights(P[m]) / g)
    A, y, wt = np.vstack(A), np.concatenate(y), np.concatenate(wt)
    sw = np.sqrt(wt)
    return np.linalg.lstsq(A * sw[:, None], y * sw, rcond=None)[0]


def predict(L0, x, g, c):
    return np.clip(np.round(L0 + g * (c[0] + c[1] * x)), LADDER_MIN, LADDER_MAX) - L0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--seed', type=int, default=12)
    args = ap.parse_args()
    interval, since = season2()
    print(f'Season 2 = rank interval {interval}, from {dt.datetime.fromtimestamp(since, dt.UTC):%Y-%m-%d}', flush=True)
    data, into, counts = anchors(fetch(interval, since))
    print(counts, flush=True)
    out = {'built': dt.datetime.now(dt.UTC).strftime('%Y-%m-%d'), 'interval': interval, 'counts': counts,
           'N': OUTLOOK_N, 'K': OUTLOOK_K, 'stride': STRIDE, 'folds': FOLDS}
    if counts['players_15'] < MIN_PLAYERS:
        out['verdict'] = f'only {counts["players_15"]} players with {RANK_FC_MIN}+ games: keep the Season 1 constants'
        print(out['verdict'])
    else:
        players = np.unique(np.concatenate([data[g][0] for g in HORIZONS]))
        fold = dict(zip(players, np.random.default_rng(args.seed).permutation(len(players)) % FOLDS))
        fof = lambda P: np.array([fold[p] for p in P])
        oof = {g: np.zeros(len(data[g][0])) for g in HORIZONS}
        raw = {g: np.zeros(len(data[g][0])) for g in HORIZONS}   # unclamped out-of-fold guess, for the band
        coefs = []
        for k in range(FOLDS):
            c = fit(data, lambda P: fof(P) != k)
            coefs.append(c)
            for g, (P, X, _, L0) in data.items():
                m = fof(P) == k
                oof[g][m] = predict(L0[m], X[m], g, c)
                raw[g][m] = g * (c[0] + c[1] * X[m])
        c = fit(data, lambda P: np.ones(len(P), bool))
        out.update(drift=round(float(c[0]), 4), step=round(float(c[1]), 4),
                   fold_spread={'drift': [round(float(min(x[0] for x in coefs)), 4), round(float(max(x[0] for x in coefs)), 4)],
                                'step': [round(float(min(x[1] for x in coefs)), 4), round(float(max(x[1] for x in coefs)), 4)]},
                   mae={}, band={})
        for g, (P, X, Y, L0) in data.items():
            wt = weights(P)
            mae = lambda pred: round(float(np.sum(wt * np.abs(Y - pred)) / wt.sum()), 3)
            out['mae'][g] = {'no_change': mae(np.zeros(len(Y))), 'season1': mae(predict(L0, X, g, OLD)), 'refit_oof': mae(oof[g]), 'n': len(Y)}
            res = Y - raw[g]
            order = np.argsort(res); cw = np.cumsum(wt[order]) / wt.sum()
            q = lambda p: round(float(res[order][np.searchsorted(cw, p)]), 2)
            out['band'][g] = [q(0.2), q(0.8)]
        # Does one DRIFT/STEP pair hold all season? Refit at 50 games by how far into Season 2 the player was.
        # If win rate stops predicting (STEP under MIN_STEP) in any phase, the linear form is wrong for Season 2 and
        # the constants are not swapped: the pooled pair would mostly be a season-start climb pointing everyone up.
        out['by_phase_50'] = {}
        P, X, Y, L0 = data[50]
        for name, lo, hi in PHASES:
            m = (into[50] >= lo) & (into[50] < hi)
            c = fit({50: (P[m], X[m], Y[m], L0[m])}, lambda Q: np.ones(len(Q), bool))
            out['by_phase_50'][name] = {'drift': round(float(c[0]), 4), 'step': round(float(c[1]), 4), 'n': int(m.sum()),
                                        'per_game_at_35pct': round(float(c[0] + c[1] * -0.3), 4)}
        out['adopt'] = all(v['step'] >= MIN_STEP for v in out['by_phase_50'].values())
        print(json.dumps(out, indent=1))
    json.dump(out, open(os.path.join(HERE, 'outlook_out.json'), 'w'), indent=1)


if __name__ == '__main__':
    main()
