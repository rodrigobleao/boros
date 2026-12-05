/** Wires the optimistic board to React: one per query client, so a change made in the chat shows on the board. */
import type { Card } from "@boros/shared";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { api } from "./api";
import type { BoardDeps } from "./board-actions";
import { type BoardView, OptimisticBoard, viewBoard } from "./board-optimistic";

const boards = new WeakMap<QueryClient, OptimisticBoard>();

function boardOf(qc: QueryClient): OptimisticBoard {
  const known = boards.get(qc);
  if (known) return known;
  const board = new OptimisticBoard({
    load: (project) =>
      qc.fetchQuery({
        queryKey: ["cards", project],
        queryFn: () => api<Card[]>("GET", `/api/projects/${project}/cards`),
        staleTime: 0,
        retry: false,
      }),
  });
  boards.set(qc, board);
  return board;
}

/** The optimistic board and what its actions need; re-renders on every change of it. */
export function useOptimisticBoard(): BoardDeps {
  const qc = useQueryClient();
  const board = boardOf(qc);
  useSyncExternalStore(board.subscribe, board.snapshot);
  return useMemo(
    () => ({
      board,
      request: api,
      refresh: (project: string) => qc.invalidateQueries({ queryKey: ["cards", project] }),
    }),
    [board, qc],
  );
}

/** The project's cards as the board shows them. */
export function useBoardView(board: OptimisticBoard, project: string, cards: Card[] | undefined): BoardView {
  useEffect(() => {
    if (cards) board.observe(project, cards);
  }, [board, project, cards]);
  return viewBoard(cards ?? [], board.changes(project));
}
