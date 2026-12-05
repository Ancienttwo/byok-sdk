import { Image, resource, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import { readEffectShot } from "../../store.ts";
import { captionTextClass, cx, Spinner } from "../../ui/index.ts";

/**
 * One screenshot of an external operation (ADR-058 D8, DESIGN.md §26): the canonical PNG the runner encoded, which the
 * Host passes by id (`effects.shot`) and never decodes. It is the one `Image` that shows bytes from the Host; a model,
 * page or Markdown image never reaches it. It keeps the PNG's aspect ratio in the width it is given.
 */
export function EffectShot(props: { id: string; step: number; testID: string }) {
  const shot = resource(
    () => props.id,
    async (id) => await readEffectShot(id),
  );
  const label = () => t("effects.preview.shot", { step: String(props.step + 1) });
  return (
    <View testID={props.testID} class="w-full">
      <If when={shot.loading() && shot() === undefined}>
        <Spinner size="sm" label={label()} />
      </If>
      <If when={shot()}>
        {(loaded) => (
          <Image
            testID={`${props.testID}-image`}
            accessibilityLabel={label()}
            src={`data:image/png;base64,${loaded().png}`}
            fadeDuration={0}
            class="w-full rounded border border-border"
            style={{ aspectRatio: loaded().width / loaded().height }}
          />
        )}
      </If>
      <If when={shot() === null || shot.error() !== undefined}>
        <Text testID={`${props.testID}-missing`} class={cx(captionTextClass(), "text-muted-foreground")}>{t("effects.preview.noShot")}</Text>
      </If>
    </View>
  );
}
