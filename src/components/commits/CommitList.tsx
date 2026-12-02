/**
 * コミットリスト（docs/DESIGN.md §6.3）。
 *
 * **グラフ列とリスト列は同じスクロールコンテナに置く。** 別コンテナにして
 * `scrollTop` を同期させる作りは、慣性スクロールやトラックパッドで必ずずれる。
 * グラフは行の背後に敷いた 1 枚の SVG で、リストの窓と同じ範囲だけを描く。
 *
 * 仮想スクロールは `@tanstack/react-virtual`。行高は `graphPath.ts` の `ROW_HEIGHT`
 * 固定で、計測はしない（数万行を計測すると開くたびにレイアウトが走る）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { compareItem, fetchMergeItem } from "../common/refMenu";
import { containmentMenuItems } from "../common/containmentText";
import { refLabel } from "../../lib/containment";
import { useContainment } from "../../store/containment";
import { publishFollowed, useFileHistory } from "../../store/fileHistory";
import { CommitGraph } from "../graph/CommitGraph";
import type { WorkingSummary } from "../../lib/workingTree";
import { WorkingTreeRow } from "./WorkingTreeRow";
import { useCommitNavigation } from "../../hooks/useCommitNavigation";
import { useCommitSearch } from "../../hooks/useCommitSearch";
import { hitMarkers, hitRows, rowOf, searchView, type SearchNote } from "../../lib/commitSearch";
import { isTyping, matches } from "../../lib/shortcuts";
import { ja } from "../../i18n/ja";
import { graphWidth, ROW_HEIGHT } from "../../lib/graphPath";
import type {
  ColumnWidths,
  CommitMeta,
  GraphOrder,
  HeadInfo,
  LaneLayout,
  RefEntry,
  UiSettings,
} from "../../lib/ipc";
import { CommitRow } from "./CommitRow";
import { hiddenRefLabel } from "../../lib/refChips";
import { groupRefsBySha } from "./RefChips";
import { ScrollbarRefMarkers } from "./ScrollbarRefMarkers";

/** 列幅の下限。これ以上狭めると見出しが読めなくなる。 */
const MIN_COLUMN = 60;

/** 画面外に余分に描く行数。速いスクロールで空白が見えないだけの厚みを持たせる。 */
const OVERSCAN = 12;

/**
 * 列見出しの高さ。**app.css の `--head-height` と一致していなければならない。**
 *
 * 見出しは行と同じスクロールコンテナの中にいる（外に出すと横スクロールでずれる）ので、
 * 行より手前にこのぶんの領域がある。仮想スクロールにも `scrollMargin` として教える。
 */
const HEAD_HEIGHT = 26;

type Props = {
  /** 探すときに Rust へ渡す（T-35）。行の材料としては使わない。 */
  repositoryId: string;
  /** 読み込んだ全コミット。**並べる順と件数を決めるのは `layout.rows`。** */
  commits: CommitMeta[];
  layout: LaneLayout;
  refs: RefEntry[];
  head: HeadInfo;
  columns: ColumnWidths;
  dateFormat: UiSettings["dateFormat"];
  selectedSha: string | null;
  /** 2 点比較の比較元。`null` なら比較していない（T-15）。 */
  compareSha: string | null;
  /**
   * 作業ツリーの擬似行（T-16。docs/DESIGN.md §7.5）。
   * **クリーンなときは `null`** を渡して行ごと出さない。
   */
  worktree: {
    summary: WorkingSummary;
    selected: boolean;
    onSelect: () => void;
  } | null;
  /**
   * 外から「この SHA を見せてほしい」と言われたとき（ブランチツリーのジャンプ）。
   * 連番が変わったときだけ動く。選択そのものは `selectedSha` が正。
   */
  jumpTo: { sha: string; nonce: number } | null;
  order: GraphOrder;
  onSelect: (sha: string, compare: boolean) => void;
  /** 行の右クリックから checkout の確認を出す（T-18。docs/DESIGN.md §8.1）。 */
  onCheckoutCommit: (sha: string) => void;
  /**
   * コミットメッセージ**全文**をコピーする。
   *
   * ここで `commit.subject` を渡してはいけない。**要約 1 行しか入っていない。**
   * 全文は git に聞く必要があるので、リポジトリを知っている側でやる。
   */
  onCopyMessage: (sha: string) => void;
  /** ref チップの右クリックから checkout の確認を出す（T-18）。 */
  onCheckoutRef: (entry: RefEntry) => void;
  /** 同じく、現在のブランチへ取り込む確認を出す。 */
  onMergeRef: (entry: RefEntry) => void;
  /** 取ってきてから取り込む確認を出す（T-31。docs/DESIGN.md §8.6）。 */
  onFetchMergeRef: (entry: RefEntry) => void;
  /** 短い通知（コピーの結果）。 */
  onNotice: (message: string) => void;
  onColumnsChange: (next: ColumnWidths) => void;
  onOrderChange: (next: GraphOrder) => void;
};

export function CommitList({
  repositoryId,
  commits,
  layout,
  refs,
  head,
  columns,
  dateFormat,
  selectedSha,
  compareSha,
  worktree,
  jumpTo,
  order,
  onSelect,
  onCheckoutCommit,
  onCopyMessage,
  onCheckoutRef,
  onMergeRef,
  onFetchMergeRef,
  onNotice,
  onColumnsChange,
  onOrderChange,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState("");
  const [jumpMissed, setJumpMissed] = useState(false);
  /** 行の右クリックメニュー（T-18）。親・子の選択メニューとは別に持つ。 */
  const [rowMenu, setRowMenu] = useState<{ sha: string; x: number; y: number } | null>(null);
  /** ref チップの右クリックメニュー（T-18）。**行とは対象が違う**ので別に持つ。 */
  const [chipMenu, setChipMenu] = useState<{
    entry: RefEntry;
    sha: string;
    x: number;
    y: number;
  } | null>(null);
  /**
   * `+N` を押したときの 1 段目のメニュー（T-48）。**畳んだ ref を選ばせ**、選んだら同じ場所に
   * その ref のいつものメニュー（`chipMenu`）を出す。
   */
  const [moreMenu, setMoreMenu] = useState<{
    hidden: RefEntry[];
    sha: string;
    x: number;
    y: number;
  } | null>(null);

  /**
   * 実際に並べるコミット。**`layout.rows` が正**で、`commits` はその材料。
   *
   * レーンは可視 ref で絞られ、並び順（topo / date）でも組み替わる。行の文字を
   * `commits` の添字で引くと、**絞り込みや date 表示でグラフと 1 行ずつずれる**。
   * どちらの経路でも `rows` に合わせる。
   */
  const shown = useMemo(() => {
    const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
    const list: CommitMeta[] = [];
    for (const row of layout.rows) {
      const commit = bySha.get(row.sha);
      if (commit !== undefined) list.push(commit);
    }
    return list;
  }, [commits, layout]);

  /**
   * 擬似行のぶん。**レーン計算の対象外**なので `layout.rows` には無い（CLAUDE.md §3-6）。
   * 行番号はこのぶんだけずれるので、グラフ側は `rowOffset` で下げて描く。
   */
  const extra = worktree === null ? 0 : 1;

  const virtualizer = useVirtualizer({
    count: shown.length + extra,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
    // 行の手前に見出しがあるぶん。これが無いと行番号と位置が 1 行ぶんずれる。
    scrollMargin: HEAD_HEIGHT,
  });

  const items = virtualizer.getVirtualItems();
  const start = items.length === 0 ? 0 : items[0].index;
  const end = items.length === 0 ? 0 : items[items.length - 1].index + 1;

  const indexBySha = useMemo(() => {
    const map = new Map<string, number>();
    shown.forEach((commit, i) => map.set(commit.sha, i));
    return map;
  }, [shown]);

  const laneBySha = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of layout.rows) map.set(row.sha, row.lane);
    return map;
  }, [layout]);

  const refsBySha = useMemo(() => groupRefsBySha(refs), [refs]);

  /**
   * 擬似行のノードを置くレーンと、HEAD へ点線を引いてよいか。
   *
   * **点線を引くのは HEAD が真下にあるときだけ。** 途中に別のコミットが挟まると、
   * 線がどこへ向かっているのか分からなくなる（DESIGN.md §7.5）。
   */
  const headLane = head.sha === null ? 0 : (laneBySha.get(head.sha) ?? 0);
  const connectedToHead = head.sha !== null && shown[0]?.sha === head.sha;

  /**
   * その行が見えるところまでスクロールする。
   *
   * `scrollToIndex` を使わないのは、上端に寄せたときに **貼り付いた見出しの下に
   * 潜ってしまう**ため。見出しの高さを引いた範囲を可視域として自分で数える。
   */
  const reveal = useCallback(
    (row: number) => {
    const element = scrollRef.current;
    if (element === null) return;
    // 行番号はコミットの並びのもの。擬似行のぶん下へずれている。
    const top = HEAD_HEIGHT + (row + extra) * ROW_HEIGHT;
    if (top - HEAD_HEIGHT < element.scrollTop) {
      element.scrollTop = top - HEAD_HEIGHT;
    } else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
      element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
    }
    },
    [extra],
  );

  const anchorFor = useCallback(
    (row: number) => {
      const element = scrollRef.current;
      if (element === null) return { x: 200, y: 200 };
      const box = element.getBoundingClientRect();
      return {
        x: box.left + 120,
        y:
          box.top + HEAD_HEIGHT + (row + extra) * ROW_HEIGHT - element.scrollTop + ROW_HEIGHT,
      };
    },
    [extra],
  );

  /** ジャンプとキーボード操作は**常に 1 点選択**（比較は Ctrl+クリックだけ）。 */
  const selectOnly = useCallback((sha: string) => onSelect(sha, false), [onSelect]);

  // 右クリックの「〈相手〉に入っているか調べる」の相手（T-38）。
  const containment = useContainment();
  const containmentTarget =
    containment.target === null
      ? null
      : { name: containment.target, label: refLabel(refs, containment.target) };

  // ブランチツリーからのジャンプ。処理済みの連番を覚えておき、再描画では動かない。
  const handledJump = useRef(0);
  useEffect(() => {
    if (jumpTo === null || jumpTo.nonce === handledJump.current) return;
    handledJump.current = jumpTo.nonce;
    const row = indexBySha.get(jumpTo.sha);
    if (row === undefined) return;
    selectOnly(jumpTo.sha);
    reveal(row);
  }, [jumpTo, indexBySha, selectOnly, reveal]);

  // 取り込まれているかの印から squash コミットへ（T-38）。
  // **相手をグラフから外していると行が無い。** 黙って何も起きないと壊れたように見える。
  const jumpSquash = useCallback(
    (sha: string) => {
      const row = indexBySha.get(sha);
      if (row === undefined) {
        onNotice(ja.containment.squashHidden);
        return;
      }
      selectOnly(sha);
      reveal(row);
    },
    [indexBySha, onNotice, selectOnly, reveal],
  );

  const { choice, closeChoice } = useCommitNavigation({
    commits: shown,
    indexBySha,
    selectedSha,
    headSha: head.sha,
    onSelect: selectOnly,
    onReveal: reveal,
    anchorFor,
    enabled: shown.length > 0,
  });

  /** HEAD の行。読み込んだ範囲に無ければ `undefined`（unborn / 可視 ref で外れた）。 */
  const headRow = head.sha === null ? undefined : indexBySha.get(head.sha);

  /**
   * コミット検索（T-35。docs/DESIGN.md §6.6）。
   *
   * 当たりを行に落とすのは `lib/commitSearch.ts` の純関数で、ここは**呼んで描くだけ**。
   * 渡す並びは `shown`（＝ `LaneLayout.rows` から作ったもの）。**`commits` を渡すと
   * 絞り込みや date 表示で印が 1 行ずつずれる。**
   */
  const shownShas = useMemo(() => shown.map((commit) => commit.sha), [shown]);
  const selectedRow = selectedSha === null ? null : (indexBySha.get(selectedSha) ?? null);
  const search = useCommitSearch(repositoryId, shownShas, selectedRow, commits.length);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchHits = useMemo(() => hitRows(search.hits), [search.hits]);
  /** ツールバーの出し分け。**判定は `searchView` にあり、ここは描くだけ。** */
  const view = searchView(search);
  const currentHitRow = rowOf(search.hits, search.current);
  /** スクロールバーに置く当たりの印（T-40）。置き場所は `hitMarkers` が決める。 */
  const scrollbarHits = useMemo(
    () => hitMarkers(search.hits, shown.length, search.current),
    [search.hits, shown.length, search.current],
  );

  /**
   * 変更ファイルの右クリックから頼まれた検索（T-40。`store/fileHistory.ts`）。
   * **連番が変わったときだけ動く**（同じファイルをもう一度押しても探し直す）。
   */
  const fileHistory = useFileHistory();
  const handledRequest = useRef(fileHistory.request?.nonce ?? 0);
  const { searchFor } = search;
  useEffect(() => {
    const request = fileHistory.request;
    if (request === null || request.nonce === handledRequest.current) return;
    handledRequest.current = request.nonce;
    if (request.repositoryId !== repositoryId) return;
    searchFor(request.input);
  }, [fileHistory.request, repositoryId, searchFor]);

  // 辿った名前を知らせる。**当たりへ移ったときに、そのコミットでの名前のファイルを選ぶ**のに使う。
  useEffect(() => {
    publishFollowed(repositoryId, search.paths);
  }, [repositoryId, search.paths]);

  // 当たりへ飛ぶ。**連番が変わったときだけ動く**（`jumpTo` と同じ作り）。
  const handledFocus = useRef(0);
  useEffect(() => {
    const focus = search.focus;
    if (focus === null || focus.nonce === handledFocus.current) return;
    handledFocus.current = focus.nonce;
    const commit = shown[focus.row];
    if (commit === undefined) return;
    selectOnly(commit.sha);
    reveal(focus.row);
  }, [search.focus, shown, selectOnly, reveal]);

  // `Ctrl+Shift+F` で検索欄へ。**キーの形は `lib/shortcuts.ts` の表だけが持つ。**
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "findCommits")) return;
      // 入力欄で打っている最中でも、この組み合わせは奪ってよい（文字が打てなくならない）。
      if (isTyping(event.target) && event.target !== searchInput.current) return;
      event.preventDefault();
      searchInput.current?.focus();
      searchInput.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /** SHA ジャンプ。前方一致で最初に当たった行へ飛ぶ。 */
  const runJump = () => {
    const needle = jump.trim().toLowerCase();
    if (needle === "") return;
    const row = shown.findIndex(
      (commit) => commit.sha.startsWith(needle) || commit.shortSha.startsWith(needle),
    );
    setJumpMissed(row < 0);
    if (row < 0) return;
    selectOnly(shown[row].sha);
    reveal(row);
  };

  const resize = (key: keyof ColumnWidths) => (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = columns[key];

    const move = (moveEvent: PointerEvent) => {
      const next = Math.max(MIN_COLUMN, startWidth + moveEvent.clientX - startX);
      onColumnsChange({ ...columns, [key]: Math.round(next) });
    };
    const up = () => {
      handle.releasePointerCapture(event.pointerId);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };

  // グラフ列は幅を持つ列として扱う。レーン数に上限が無いので、全部を常に見せようと
  // すると（onyx は 49 レーンあった）本文が画面の外へ押し出される。既定は 200px で、
  // 見出しの取っ手を引けば全レーンまで広げられる（docs/DESIGN.md §5.1-4）。
  const width = Math.min(columns.graph, graphWidth(layout.maxLane));

  return (
    <div className="commits">
      <div className="commits__toolbar">
        <label className="commits__jump">
          {ja.commits.jumpLabel}
          <input
            className="input"
            value={jump}
            placeholder={ja.commits.jumpPlaceholder}
            onChange={(event) => {
              setJump(event.target.value);
              setJumpMissed(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") runJump();
            }}
          />
        </label>
        {jumpMissed && <span className="commits__missed">{ja.commits.jumpNotFound}</span>}

        {/* **ことばで探す**（T-35。docs/DESIGN.md §6.6）。隣の SHA 欄とは
            書き出しで見分ける（「SHA」と「ことば」）。探すのは押されたときだけで、
            打つたびには走らせない。 */}
        <label className="commits__search">
          {ja.commits.searchLabel}
          <input
            ref={searchInput}
            className="input"
            value={search.input}
            placeholder={ja.commits.searchPlaceholder}
            title={ja.commits.searchHint}
            onChange={(event) => search.setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") search.run();
            }}
          />
        </label>
        <button
          type="button"
          className="button button--small"
          disabled={search.running}
          onClick={search.run}
        >
          {search.running ? ja.commits.searchRunning : ja.commits.searchRun}
        </button>

        {/* 当たりが無いときも**押せない形で残す**（CLAUDE.md §6）。理由はホバーで出す。 */}
        <button
          type="button"
          className="button button--small"
          disabled={!view.canStep}
          title={view.canStep ? undefined : ja.commits.searchNothingToStep}
          onClick={() => search.step(-1)}
        >
          {ja.commits.searchPrev}
        </button>
        <button
          type="button"
          className="button button--small"
          disabled={!view.canStep}
          title={view.canStep ? undefined : ja.commits.searchNothingToStep}
          onClick={() => search.step(1)}
        >
          {ja.commits.searchNext}
        </button>
        {/* コード内容を探している間だけ（T-36）。**中止ボタンは走っている間しか出さない。** */}
        {view.progress !== null && (
          <span className="commits__note">
            {view.progress.kind === "estimate"
              ? ja.commits.searchEstimate(view.progress.seconds, view.progress.elapsed)
              : ja.commits.searchOverdue(view.progress.elapsed)}
          </span>
        )}
        {view.canCancel && (
          <button type="button" className="button button--small" onClick={search.cancel}>
            {ja.commits.searchCancel}
          </button>
        )}
        {view.position !== null && (
          <span className="commits__note">
            {ja.commits.searchPosition(view.position.current, view.position.total)}
          </span>
        )}
        {view.canClear && (
          <button type="button" className="button button--small" onClick={search.clear}>
            {ja.commits.searchClear}
          </button>
        )}
        {view.notes.map((note) => (
          <span
            key={noteKey(note)}
            className={note.kind === "failed" ? "commits__searchError" : "commits__searchNote"}
          >
            {noteText(note)}
          </span>
        ))}

        {/* **HEAD へ戻る道を見えるところに置く**（T-18）。checkout で HEAD が動くと
            選択行が遠くに取り残されるので、`Ctrl+H` を知らなくても戻れるようにする。
            HEAD が読み込んだ範囲に無いとき（unborn / 絞り込みで外れた）は押せない。 */}
        <button
          type="button"
          className="button button--small"
          disabled={headRow === undefined}
          title={ja.commits.toHeadHint}
          onClick={() => {
            if (headRow === undefined) return;
            selectOnly(shown[headRow].sha);
            reveal(headRow);
          }}
        >
          {ja.commits.toHead}
        </button>

        <div className="app__spacer" />

        {/* 2 点比較は操作が見えないので、比較していないときだけ出す（T-15）。 */}
        {compareSha === null && <span className="commits__note">{ja.compare.hint}</span>}

        {/* date-order は線が交差する（docs/DESIGN.md §4.3）。切替で git log は走らない。 */}
        {order === "date" && <span className="commits__note">{ja.graph.orderDateNote}</span>}
        <label className="commits__order">
          {ja.graph.order}
          <select
            className="select"
            value={order}
            onChange={(event) => onOrderChange(event.target.value as GraphOrder)}
          >
            <option value="topo">{ja.graph.orderTopo}</option>
            <option value="date">{ja.graph.orderDate}</option>
          </select>
        </label>
        <span className="commits__count">{ja.commits.total(shown.length)}</span>
      </div>

      <div className="commits__body">
        <div className="commits__scroll" ref={scrollRef}>
          {/* 見出しは行と同じ横スクロールに乗せる。縦は sticky で貼り付く。 */}
          <div className="commits__head">
            <Header label={ja.commits.graph} width={width} onResize={resize("graph")} />
            <Header
              label={ja.commits.subject}
              width={columns.subject}
              onResize={resize("subject")}
            />
            <Header label={ja.commits.author} width={columns.author} onResize={resize("author")} />
            <Header label={ja.commits.date} width={columns.date} onResize={resize("date")} />
            <Header label={ja.commits.sha} width={columns.sha} onResize={resize("sha")} />
          </div>

          <div className="commits__inner" style={{ height: virtualizer.getTotalSize() }}>
            {/* 行の背後に敷く。行と同じ座標系なので、ずれようがない。 */}
            <CommitGraph
              rows={layout.rows}
              maxLane={layout.maxLane}
              commits={shown}
              start={Math.max(0, start - extra)}
              end={Math.max(0, end - extra)}
              rowOffset={extra}
              headSha={head.sha}
              selectedSha={selectedSha}
              columnWidth={width}
            />

            {items.map((item) => {
              // 擬似行は最上部の 1 行だけ。**コミットではない**ので別に描く。
              if (worktree !== null && item.index === 0) {
                return (
                  <div
                    key="worktree"
                    className="commits__row"
                    style={{ transform: `translateY(${item.start - HEAD_HEIGHT}px)` }}
                  >
                    <WorkingTreeRow
                      summary={worktree.summary}
                      selected={worktree.selected}
                      columns={columns}
                      graphWidth={width}
                      headLane={headLane}
                      connected={connectedToHead}
                      onSelect={worktree.onSelect}
                    />
                  </div>
                );
              }

              const commit = shown[item.index - extra];
              return (
                <div
                  key={commit.sha}
                  className="commits__row"
                  // `item.start` は scrollMargin 込み。行はその内側に置くので引く。
                  style={{ transform: `translateY(${item.start - HEAD_HEIGHT}px)` }}
                >
                  <CommitRow
                    commit={commit}
                    refs={refsBySha.get(commit.sha) ?? EMPTY_REFS}
                    headBranch={head.branch}
                    detachedHead={head.detached && head.sha === commit.sha}
                    selected={selectedSha === commit.sha}
                    compareFrom={compareSha === commit.sha}
                    hit={searchHits.has(item.index - extra)}
                    hitCurrent={currentHitRow === item.index - extra}
                    columns={columns}
                    dateFormat={dateFormat}
                    graphWidth={width}
                    onSelect={onSelect}
                    onContextMenu={(sha, x, y) => setRowMenu({ sha, x, y })}
                    onRefContextMenu={(entry, x, y) => {
                      onSelect(commit.sha, false);
                      setChipMenu({ entry, sha: commit.sha, x, y });
                    }}
                    // チップの右クリックと同じく、**その行も選ぶ**（メニューの対象と選択をずらさない）。
                    onRefMoreMenu={(hidden, x, y) => {
                      onSelect(commit.sha, false);
                      setMoreMenu({ hidden, sha: commit.sha, x, y });
                    }}
                    onJumpSquash={jumpSquash}
                  />
                </div>
              );
            })}
          </div>
        </div>

        <ScrollbarRefMarkers
          refs={refs}
          rowIndexBySha={indexBySha}
          laneBySha={laneBySha}
          total={shown.length}
          hits={scrollbarHits}
          onJump={reveal}
        />
      </div>

      {choice !== null && (
        <ContextMenu x={choice.x} y={choice.y} items={choice.items} onClose={closeChoice} />
      )}

      {rowMenu !== null && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          items={rowMenuItems(
            shown.find((commit) => commit.sha === rowMenu.sha) ?? null,
            onCheckoutCommit,
            onCopyMessage,
            onNotice,
          )}
          onClose={() => setRowMenu(null)}
        />
      )}

      {moreMenu !== null && (
        <ContextMenu
          x={moreMenu.x}
          y={moreMenu.y}
          items={moreMenu.hidden.map((entry) => ({
            label: hiddenRefLabel(entry),
            title: entry.name,
            onSelect: () =>
              setChipMenu({ entry, sha: moreMenu.sha, x: moreMenu.x, y: moreMenu.y }),
          }))}
          onClose={() => setMoreMenu(null)}
        />
      )}

      {chipMenu !== null && (
        <ContextMenu
          x={chipMenu.x}
          y={chipMenu.y}
          items={chipMenuItems(chipMenu.entry, chipMenu.sha, head.branch, {
            onCheckoutRef,
            onMergeRef,
            onFetchMergeRef,
            onCheckoutCommit,
            containmentTarget,
          })}
          onClose={() => setChipMenu(null)}
        />
      )}
    </div>
  );
}

/**
 * ref チップの右クリックメニュー（T-18。docs/DESIGN.md §8.1）。
 *
 * **行のメニューとは対象が違う。** 行はコミットに対する操作、チップはその ref に対する操作。
 * 同じ場所から**両方**辿れるようにしてある — ブランチ名の上で右クリックしたとき、
 * 「そのブランチへ切り替える」のか「そのコミットを detached で見る」のかは
 * 利用者にしか決められない。
 *
 * **ここで可否を判定しない。** 判定は Rust 側の 1 箇所で、押せない理由は確認画面に出す。
 */
function chipMenuItems(
  entry: RefEntry,
  sha: string,
  headBranch: string | null,
  actions: {
    onCheckoutRef: (entry: RefEntry) => void;
    onMergeRef: (entry: RefEntry) => void;
    onFetchMergeRef: (entry: RefEntry) => void;
    onCheckoutCommit: (sha: string) => void;
    containmentTarget: { name: string; label: string } | null;
  },
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    {
      // リモート追跡ブランチなら、確認画面で「ローカルブランチを作る」も選べる。
      label: ja.commits.checkoutRef(entry.shortName),
      onSelect: () => actions.onCheckoutRef(entry),
    },
  ];

  if (entry.kind !== "tag") {
    items.push({
      label:
        headBranch === null
          ? ja.refTree.merge
          : ja.refTree.mergeInto(headBranch, entry.shortName),
      title: ja.refTree.mergeHint,
      onSelect: () => actions.onMergeRef(entry),
    });
    // **ref ツリーと同じ項目を出す。** 片方だけにあると、どこから辿れるのか読めない。
    items.push(fetchMergeItem(entry, headBranch, actions.onFetchMergeRef));
  }

  // 取り込まれているか（T-38）。**ブランチ一覧と同じ項目**（`containmentText.ts`）。
  items.push(...containmentMenuItems(entry, actions.containmentTarget));
  // ブランチ同士を比べる（T-41）。**ブランチ一覧と同じ項目**（`refMenu.ts`）。タグにも出す。
  items.push(compareItem(entry));

  items.push({
    label: ja.commits.checkoutHere,
    onSelect: () => actions.onCheckoutCommit(sha),
  });

  return items;
}

/**
 * 行の右クリックメニュー（T-18。docs/DESIGN.md §8.1）。
 *
 * **コミットへの checkout は必ず detached。** ここからブランチを作る経路は置かない
 * （ブランチを作るのはリモート追跡ブランチの checkout だけ — CLAUDE.md §1）。
 */
function rowMenuItems(
  commit: CommitMeta | null,
  onCheckoutCommit: (sha: string) => void,
  onCopyMessage: (sha: string) => void,
  onNotice: (message: string) => void,
): ContextMenuItem[] {
  if (commit === null) return [];
  return [
    {
      label: ja.commits.checkoutHere,
      onSelect: () => onCheckoutCommit(commit.sha),
    },
    {
      label: ja.commits.copySha,
      onSelect: () => void copyText(commit.sha, onNotice),
    },
    {
      // **全文。** 一覧が持っているのは要約 1 行だけなので、git に聞きに行く。
      label: ja.commits.copyMessage,
      onSelect: () => onCopyMessage(commit.sha),
    },
  ];
}

/** クリップボードへ書く。**失敗したら黙らず通知する**（`RefTree` と同じ扱い）。 */
async function copyText(text: string, onNotice: (message: string) => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    onNotice(ja.commits.copied(text));
  } catch {
    onNotice(ja.commits.copyFailed);
  }
}

/** 参照が毎回変わると `CommitRow` の memo が効かない。 */
const EMPTY_REFS: RefEntry[] = [];

function Header({
  label,
  width,
  onResize,
}: {
  label: string;
  width: number;
  onResize: (event: React.PointerEvent<HTMLDivElement>) => void;
}) {
  return (
    <div className="commits__col" style={{ width }}>
      <span>{label}</span>
      <div className="commits__grip" onPointerDown={onResize} />
    </div>
  );
}

/** 知らせの種類 → 文言。**どれを出すかは `searchView` が決めてある**ので、ここは引くだけ。 */
function noteText(note: SearchNote): string {
  switch (note.kind) {
    case "none":
      return ja.commits.searchNone;
    case "hidden":
      return ja.commits.searchHidden(note.count);
    case "cancelled":
      return ja.commits.searchCancelled;
    case "failed":
      return `${ja.commits.searchFailed}${note.detail}`;
    case "duplicate":
      return ja.commits.searchDuplicate(`${note.key}:`);
    case "emptyValue":
      return ja.commits.searchEmptyValue(`${note.key}:`);
    case "followed":
      return ja.commits.searchFollowed(note.names);
    case "truncated":
      return ja.commits.searchTruncated(note.count);
  }
}

function noteKey(note: SearchNote): string {
  return "key" in note ? `${note.kind}-${note.key}` : note.kind;
}
