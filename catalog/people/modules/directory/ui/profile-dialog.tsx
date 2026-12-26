// What a person says of themselves: how to reach them, what they are good at, their birthday.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { useState } from "react";

import { useApp, useRun, type Entry } from "../../../shared/ui/store.tsx";
import type { editProfile } from "../actions/edit-profile.action.ts";

const words = (text: string) => [
  ...new Set(
    text
      .split(",")
      .map((word) => word.trim())
      .filter(Boolean),
  ),
];
const BIRTHDAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function ProfileDialog({ of, onClose }: { of: Entry; onClose: () => void }) {
  const app = useApp();
  const { run, pending } = useRun<typeof editProfile>("directory.editProfile");
  const [text, setText] = useState({
    email: of.email,
    phone: of.phone,
    pronouns: of.pronouns,
    about: of.about,
    skills: of.skills.join(", "),
    clubs: of.clubs.join(", "),
    birthday: of.birthday ?? "",
  });
  type Key = keyof typeof text;
  const line = (key: Key, label: string, more: { hint?: string; max: number }) => (
    <Field label={label} {...(more.hint ? { hint: more.hint } : {})}>
      {(control) => (
        <Input
          {...control}
          maxLength={more.max}
          value={text[key]}
          onChange={(event) => setText({ ...text, [key]: event.target.value })}
        />
      )}
    </Field>
  );
  const birthday = text.birthday.trim();
  const save = () =>
    run(
      {
        ...text,
        personId: of.id,
        skills: words(text.skills),
        clubs: words(text.clubs),
        birthday: birthday || null,
      },
      () => {
        app.say("Saved", of.name);
        onClose();
      },
    );
  return (
    <Dialog
      title={of.id === app.me?.id ? "Your profile" : `Profile of ${of.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={pending || (birthday !== "" && !BIRTHDAY.test(birthday))}
            onClick={save}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <div className="pp-two">
          {line("email", "Email", { max: 200 })}
          {line("phone", "Phone", { max: 40 })}
          {line("pronouns", "Pronouns", { max: 40 })}
          {line("birthday", "Birthday", { max: 5, hint: "Month and day: 12-19. Never the year." })}
        </div>
        <Field label="About">
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              maxLength={600}
              value={text.about}
              onChange={(event) => setText({ ...text, about: event.target.value })}
            />
          )}
        </Field>
        {line("skills", "Ask about", {
          max: 400,
          hint: "What you help with, with commas between.",
        })}
        {line("clubs", "Clubs", { max: 400 })}
      </div>
    </Dialog>
  );
}
