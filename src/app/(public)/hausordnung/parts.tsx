import Link from "next/link";

/** Gemeinsame Bausteine der Hausordnung (DE, EN, NL). */
export const Block = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mt-12">
    <h2 className="text-[26px] sm:text-[30px] mb-4">{title}</h2>
    <div className="space-y-3 text-[var(--color-wh-black)] leading-relaxed [&>ul]:list-disc [&>ul]:list-inside [&>ul]:marker:text-[var(--color-wh-green)] [&>ul]:space-y-1.5">
      {children}
    </div>
  </section>
);

const ADDRESS_COPY = {
  de: {
    landline: "Festnetz",
    landlineNo: "02758 / 2014822",
    mobile: "Mobil",
    mobileNo: "0151 / 67 44 82 73",
    reach: "Am besten erreichbar täglich 15–21 Uhr, gern auch per SMS — Toni ruft zurück.",
  },
  en: {
    landline: "Landline",
    landlineNo: "+49 2758 2014822",
    mobile: "Mobile",
    mobileNo: "+49 151 67 44 82 73",
    reach: "Best reached daily between 3 and 9 pm, text messages welcome. Toni will call you back. Toni speaks German.",
  },
  nl: {
    landline: "Vast nummer",
    landlineNo: "+49 2758 2014822",
    mobile: "Mobiel",
    mobileNo: "+49 151 67 44 82 73",
    reach: "Het best bereikbaar dagelijks tussen 15 en 21 uur, sms mag ook. Toni belt terug. Toni spreekt Duits.",
  },
} as const;

export const Address = ({ lang = "de" }: { lang?: keyof typeof ADDRESS_COPY }) => {
  const c = ADDRESS_COPY[lang];
  return (
    <div className="bg-[var(--color-wh-beige)] rounded-[var(--radius-md)] p-4 mb-2">
      <strong>Toni Klauke</strong>
      <br />
      Vorm Rohrbach 1
      <br />
      59955 Winterberg-Langewiese{lang === "de" ? "" : ", Germany"}
      <br />
      {c.landline}: <a href="tel:+4927582014822">{c.landlineNo}</a>
      <br />
      {c.mobile}: <a href="tel:+4915167448273">{c.mobileNo}</a>
      <br />
      {c.reach}
    </div>
  );
};

/** Sprachwahl oben auf allen drei Fassungen. */
export const LangSwitch = ({ current }: { current: "de" | "en" | "nl" }) => {
  const items = [
    { code: "de", label: "Deutsch", href: "/hausordnung" },
    { code: "en", label: "English", href: "/hausordnung/en" },
    { code: "nl", label: "Nederlands", href: "/hausordnung/nl" },
  ] as const;
  return (
    <div className="flex gap-3 text-sm mb-6">
      {items.map((i) =>
        i.code === current ? (
          <span key={i.code} className="font-semibold text-[var(--color-wh-deep-green)]">
            {i.label}
          </span>
        ) : (
          <Link key={i.code} href={i.href} className="text-[var(--color-wh-fg-muted)] underline">
            {i.label}
          </Link>
        )
      )}
    </div>
  );
};
