// What the comments module offers the screens of the pages and the inbox, as types.
export type { CommentRow } from "./domain/entities/comment.entity.ts";
export type { listComments } from "./queries/list-comments.query.ts";

/** The operations the screens call, as types. */
export type { addComment } from "./actions/add-comment.action.ts";
export type { deleteComment } from "./actions/delete-comment.action.ts";
export type { editComment } from "./actions/edit-comment.action.ts";
export type { placeComments } from "./actions/place-comments.action.ts";
export type { settleComment } from "./actions/settle-comment.action.ts";
