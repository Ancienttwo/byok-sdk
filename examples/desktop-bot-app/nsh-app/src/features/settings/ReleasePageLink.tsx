import { View } from "nsh";
import { openAllowedExternalUrl, parseAllowedExternalUrl } from "../../links.ts";
import { LinkText } from "../../components/index.ts";

/**
 * The brand's page for getting a new version by hand (`brand.releasePageUrl`) as a link, only when its origin is one
 * `links.ts` allows (`brand.externalOrigins`); else nothing. Settings › Updates shows it for an update
 * the app cannot install, and the Host state screen while the app cannot start (DESIGN.md §13, §18). Never a link from
 * the update feed: its URLs are archives for the updater (ADR-052 D5).
 */
export function ReleasePageLink(props: {
  testID: string;
  label: string;
  releasePageUrl: string | undefined;
  allowedOrigins: readonly string[];
  centered?: boolean;
}) {
  return (
    <If when={parseAllowedExternalUrl(props.releasePageUrl ?? "", props.allowedOrigins)}>
      {(href) => (
        <View class={props.centered ? "items-center" : "items-start"}>
          <LinkText
            testID={props.testID}
            label={props.label}
            href={href()}
            onOpen={(target) => void openAllowedExternalUrl(target, props.allowedOrigins)}
          />
        </View>
      )}
    </If>
  );
}
