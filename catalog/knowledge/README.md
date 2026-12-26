# Knowledge

The wiki of the company: spaces, pages in a tree, one editor, comments, a history, and pages that
someone vouches for.

- **Spaces** open to everyone, a team or a person, to read, comment or edit. A space can ask for a
  second person's yes before a page is published.
- **Pages** start as drafts, seen by those who write in their space. A page without a space is
  private. One page can also be shared with one person.
- **History** keeps one line for each piece of work, says what changed, and goes back without losing
  anything.
- **Verified** pages have an owner who checks them again after the time the space sets.
- **Readings**: ask a team to read a page, and see who has not yet.
- **Inbox**: what to read, check or approve, and the comments that concern the person.

Rights are on the rows (`shared/access.ts`): a page someone does not open does not exist for them, in
the lists, the search and Claude alike.

The text of a page is the JSON of its editor (Tiptap). `shared/doc` reads it without the editor:
plain text for the search, Markdown in and out, the comparison of two versions.
