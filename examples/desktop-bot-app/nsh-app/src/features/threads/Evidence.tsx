import { Text, View } from "nsh";
import { t, tCount } from "../../i18n.ts";
import type { ResolveThreadEvidence } from "../../../../src/host/threads/project.ts";
import { openChatLink } from "../browser/state.ts";
import { Button, Icon, type IconName } from "../../ui/index.ts";

const KIND_ICON: Readonly<Record<ResolveThreadEvidence["kind"], IconName>> = {
  link: "external-link",
  diff: "file-text",
  test: "list-checks",
  file: "folder-open",
};

const isWeb = (ref: string) => URL.canParse(ref) && ["https:", "http:"].includes(new URL(ref).protocol);

/**
 * What a Bot showed when it marked a thread done (ADR-0082): one chip per item, its kind as the icon and its reference as
 * the words. A web link opens; the note is the chip's label for screen readers and its tooltip.
 */
export function EvidenceList(props: { evidence: readonly ResolveThreadEvidence[]; testID: string }) {
  return (
    <View testID={props.testID} role="list" accessibilityLabel={t("threads.evidence")} class="flex-row flex-wrap items-center gap-1.5">
      <Icon name="badge-check" class="size-3.5 text-success" />
      <Each of={props.evidence} key={(item) => `${item.kind}:${item.ref}`}>
        {(item, index) => (
          <Button
            testID={`${props.testID}-${index()}`}
            variant="outline"
            size="xs"
            class="max-w-72 rounded-full"
            disabled={!isWeb(item().ref)}
            accessibilityLabel={[t(`threads.evidenceKind.${item().kind}`), item().ref, item().note].filter(Boolean).join(", ")}
            onPress={() => openChatLink(item().ref, false)}
          >
            <Icon name={KIND_ICON[item().kind]} />
            <Text class="min-w-0 shrink text-xs text-foreground truncate">{item().note ?? item().ref}</Text>
          </Button>
        )}
      </Each>
    </View>
  );
}

/** A list row's mark for a thread done with evidence: the check and how many items back it. */
export function EvidenceMark(props: { count: number; testID: string }) {
  return (
    <View testID={props.testID} accessible accessibilityLabel={tCount("threads.evidenceCount", props.count)} class="flex-row items-center gap-0.5">
      <Icon name="badge-check" class="size-3.5 text-success" />
      <Text class="text-xs text-muted-foreground tabular-nums">{String(props.count)}</Text>
    </View>
  );
}
