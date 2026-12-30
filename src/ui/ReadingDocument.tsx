import { TextView, type TextViewDocument } from "nsh/base";

export function ReadingDocument(props: { document: TextViewDocument }) {
  return <TextView document={props.document} links="open" selectable class="text-foreground" />;
}

export function MarkdownNotice(props: { markdown: string }) {
  return (
    <TextView
      markdown={props.markdown}
      links="open"
      selectable
      class="gap-2 text-sm leading-5 text-foreground"
      classes={{
        heading1: "text-base font-semibold leading-6",
        heading2: "text-sm font-semibold leading-5",
        heading3: "text-sm font-medium leading-5",
        link: "text-primary underline",
      }}
    />
  );
}
