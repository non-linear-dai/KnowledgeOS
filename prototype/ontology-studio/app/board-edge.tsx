import { BaseEdge, getSmoothStepPath, type Edge, type EdgeProps } from "@xyflow/react";
import type { Point } from "./board-layout";
import { roundedWire } from "./wire-routing";

function BoardEdge(props: EdgeProps<Edge<{ points?: Point[] }>>) {
  const { data, id, markerEnd, style, interactionWidth } = props;
  const path = data?.points ? roundedWire(data.points) : getSmoothStepPath({ ...props, borderRadius: 9, offset: 20 })[0];
  return <>
    {/* A thin solid gap distinguishes crossing orthogonal paths from joins. */}
    <path d={path} aria-hidden="true" pointerEvents="none" fill="none" stroke="var(--background)" strokeWidth={6} />
    <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} interactionWidth={interactionWidth} />
  </>;
}

export const boardEdgeTypes = { board: BoardEdge };
