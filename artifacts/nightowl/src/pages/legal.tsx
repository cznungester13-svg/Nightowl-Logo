type LegalSection = {
  heading: string;
  body: string;
};

function LegalPage({
  title,
  intro,
  sections,
}: {
  title: string;
  intro: string;
  sections: LegalSection[];
}) {
  return (
    <main className="nightowl-page min-h-screen bg-[#273149] px-6 py-16 text-[#F7F2E8]">
      <div className="mx-auto w-full max-w-3xl">
        <a href="/" className="text-sm font-semibold text-[#9ed3ca] hover:underline">
          NightOwl
        </a>
        <h1 className="mt-6 text-4xl font-bold tracking-tight">{title}</h1>
        <p className="mt-3 text-sm text-[#c5d0ca]">Effective December 22, 2026</p>
        <p className="mt-6 leading-7 text-[#e8e2d4]">{intro}</p>
        <div className="mt-10 space-y-8">
          {sections.map((section) => (
            <section key={section.heading}>
              <h2 className="text-xl font-semibold">{section.heading}</h2>
              <p className="mt-2 leading-7 text-[#e8e2d4]">{section.body}</p>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}

export function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro="This policy explains, in plain language, what information NightOwl collects and how it is used."
      sections={[
        {
          heading: "What we collect",
          body: "When you create an account, we collect your email address and name through Clerk, including when you sign in with Google. When you submit a contact form, we collect the details you provide so we can respond and follow up as a lead. We also collect basic usage analytics to understand how the service is used and to improve it.",
        },
        {
          heading: "Payments",
          body: "Payments are processed by Stripe. Your card details are handled by Stripe and are not stored by NightOwl.",
        },
        {
          heading: "How we use information",
          body: "We use the information we collect to provide, operate, secure, and improve the NightOwl service, to manage your account and subscription, and to respond to your messages.",
        },
        {
          heading: "We do not sell your data",
          body: "We do not sell your personal information.",
        },
        {
          heading: "Deleting your data",
          body: "You may request deletion of your personal data at any time by contacting us. We will delete it, except where we are required to keep certain records by law.",
        },
        {
          heading: "Contact",
          body: "Questions about privacy? Email us at hello@nightowl.work.",
        },
      ]}
    />
  );
}

export function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      intro="These terms govern your use of NightOwl. By using the service, you agree to them."
      sections={[
        {
          heading: "Subscription and billing",
          body: "NightOwl is offered as a subscription costing $20 per month, billed through Stripe. By subscribing, you authorize recurring monthly charges to your payment method until you cancel.",
        },
        {
          heading: "Cancel anytime",
          body: "You may cancel your subscription at any time. Cancellation stops future charges, and you keep access until the end of the current billing period.",
        },
        {
          heading: "Acceptable use",
          body: "Use NightOwl only for lawful purposes. Do not misuse the service, attempt to disrupt or gain unauthorized access to it, or use it to infringe the rights of others. We may suspend or terminate accounts that violate these terms.",
        },
        {
          heading: "Service provided as-is",
          body: "NightOwl is provided as-is and as available, without warranties of any kind. We do not guarantee that the service will be uninterrupted or error-free.",
        },
        {
          heading: "Contact",
          body: "Questions about these terms? Email us at hello@nightowl.work.",
        },
      ]}
    />
  );
}
