FROM ruby:{{ruby}}-slim
RUN apt-get update && apt-get install -y --no-install-recommends build-essential git libpq-dev libyaml-dev pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV {{env}}=production BUNDLE_WITHOUT=development:test
COPY Gemfile{{lock}} ./
RUN bundle install
COPY . .
{{#assets}}RUN SECRET_KEY_BASE_DUMMY=1 bin/rails assets:precompile
ENV PORT={{port}}
EXPOSE {{port}}
CMD {{start}}
