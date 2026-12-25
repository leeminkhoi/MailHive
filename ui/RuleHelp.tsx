import { t } from "./i18n";
import type { RuleInput } from "./types";

/** a, b + c, -d → a hoặc b và c, trừ d. Read as in src/rules.ts. */
export function spoken(text: string): string {
	const ways = (text.match(/(?:"[^"]*"|[^,])+/g) ?? []).map((way) => way.trim()).filter(Boolean).map((way) => (way.match(/(?:"[^"]*"|\s(?!\+\s)|[^\s])+/g) ?? []).map((part) => part.trim().replace(/^\+\s+/, "")).filter((part) => part && part !== "+"));
	const wanted = ways.filter((way) => way.some((part) => !/^-\S/.test(part)));
	const never = ways.filter((way) => !wanted.includes(way)).flat().map((part) => part.slice(1));
	return [wanted.map((way) => way.map((part) => (/^-\S/.test(part) ? t("không có {0}", part.slice(1)) : part)).join(t(" và "))).join(t(" hoặc ")) || t("bất kỳ"), never.length && t("trừ {0}", never.join(", "))].filter(Boolean).join(", ");
}

const EXAMPLES: { title: string; does: string; rule: Partial<RuleInput> }[] = [
	{ title: t("Báo cáo tuần của một công ty"), does: t("bạn chọn hoặc tạo nhãn"), rule: { from_text: "no-reply@example.com, reports@example.com", words: '"weekly report"' } },
	{ title: t("Mọi thư từ một công ty"), does: t("bạn chọn nhãn, và bỏ qua Hộp thư đến"), rule: { from_text: "@example.com", folder: "archive" } },
	{ title: t("Khách đòi hoàn tiền"), does: t("gắn sao"), rule: { subject_text: t("refund, return, hoàn tiền"), star: true } },
	{ title: t("Bản tin không cần đọc"), does: t("lưu trữ và đánh dấu đã đọc"), rule: { from_text: "newsletter@, news@", folder: "archive", mark_read: true } },
];

export function Guide({ open, onUse }: { open: boolean; onUse: (rule: Partial<RuleInput>) => void }) {
	return (
		<details className="guide" open={open}>
			<summary>{t("Hướng dẫn viết quy tắc")}</summary>
			<h3>{t("Cách ghép điều kiện")}</h3>
			<dl>
				<dt><code>{t("refund, hoàn tiền")}</code></dt><dd>{t("Dấu phẩy là “hoặc”: có một trong các từ là đủ.")}</dd>
				<dt><code>inform + act</code></dt><dd>{t("Dấu cộng có khoảng trắng hai bên là “và”: phải có đủ các từ, đứng đâu cũng được.")}</dd>
				<dt><code>"act"</code></dt><dd>{t("Ngoặc kép là đúng nguyên từ hoặc cụm từ. Không có ngoặc thì")} <code>act</code> {t("khớp cả “contact”, “action”.")}</dd>
				<dt><code>example.com, -news@example.com</code></dt><dd>{t("Dấu trừ dính liền trước từ là loại trừ: thư từ example.com, nhưng bỏ qua news@example.com. Dùng được ở cả bốn ô, đi cùng ít nhất một điều kiện khác.")}</dd>
				<dt>{t("Điền nhiều ô")}</dt><dd>{t("Thư phải khớp tất cả các ô đã điền. Không phân biệt chữ hoa, chữ thường và dấu tiếng Việt.")}</dd>
			</dl>
			<h3>{t("Khi có nhiều quy tắc")}</h3>
			<ul>
				<li>{t("Một thư khớp nhiều quy tắc thì mọi quy tắc đều chạy, và thư nhận đủ các nhãn.")}</li>
				<li>{t("Chỉ gắn nhãn thì thư vẫn ở Hộp thư đến. Chọn thêm “Bỏ qua Hộp thư đến” thì thư chỉ nằm ở nhãn đó và ở Lưu trữ.")}</li>
				<li>{t("Thư có nhiều nhãn được, nhưng chỉ thuộc một nhóm và nằm ở một nơi: Hộp thư đến, Lưu trữ, Spam hoặc Thùng rác. Hai quy tắc trái nhau thì quy tắc nằm dưới thắng.")}</li>
				<li>{t("Cùng một việc cho nhiều người gửi thì viết chung một quy tắc, cách nhau bằng dấu phẩy. Khác việc thì tách ra.")}</li>
			</ul>
			<h3>{t("Mẫu")}</h3>
			<ul className="examples">
				{EXAMPLES.map(({ title, does, rule }) => (
					<li key={title}>
						<div><b>{title}</b>: {does}<br /><span className="soft">{[rule.from_text && t("Từ {0}", rule.from_text), rule.subject_text && t("Tiêu đề có {0}", rule.subject_text), rule.words && t("Nội dung có {0}", rule.words)].filter(Boolean).join(t(" và "))}</span></div>
						<button onClick={() => onUse(rule)}>{t("Dùng mẫu này")}</button>
					</li>
				))}
			</ul>
		</details>
	);
}
