import { TextView, type TextViewDocument } from "nsh/base";

export function ReadingDocument(props: { document: TextViewDocument }) {
  return <TextView document={props.document} links="open" selectable class="text-foreground" />;
}
