// The heading over a person's dishes ("YOU (PEMA)", "KARMA"), in the list and among the sent dishes. Headings are in
// capitals; "(left the table)" for someone who was removed is not, so it reads as a note, not as part of the name.

import { personName, type Person } from "./tableSessionApi";

export function PersonHeading({ person, youGuestNumber }: { person: Person; youGuestNumber: number }) {
  return (
    <>
      {personName({ ...person, left: false }, youGuestNumber)}
      {person.left && <span className="font-medium normal-case tracking-normal"> (left the table)</span>}
    </>
  );
}
