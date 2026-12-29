/**
 * OpenTelemetry tracing setup for Express + HTTP + Prisma operations.
 * Gracefully degrades to a safe no-op tracer in dev/test when no OTLP collector is configured.
 * Enable export via OTEL_EXPORTER_OTLP_ENDPOINT (or OTEL_CONSOLE_EXPORTER=true for local debugging).
 */

const { logger } = require('./logger');

let tracerProvider = null;
let initialized = false;
let otelApi = null;

try {
  otelApi = require('@opentelemetry/api');
} catch {
  otelApi = null;
}

const initTracing = () => {
  if (initialized) return tracerProvider;
  initialized = true;

  const explicitlyDisabled = process.env.OTEL_ENABLED === 'false';
  const otlpEndpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '').trim();
  const useConsoleExporter = process.env.OTEL_CONSOLE_EXPORTER === 'true';

  if (explicitlyDisabled || (!otlpEndpoint && !useConsoleExporter)) {
    logger.debug('OpenTelemetry tracing running in no-op mode (set OTEL_EXPORTER_OTLP_ENDPOINT to export spans).');
    return null;
  }

  try {
    const { NodeTracerProvider } = require('@opentelemetry/sdk-trace-node');
    const { SimpleSpanProcessor, BatchSpanProcessor, ConsoleSpanExporter } = require('@opentelemetry/sdk-trace-base');
    const resourcesMod = require('@opentelemetry/resources');
    const { registerInstrumentations } = require('@opentelemetry/instrumentation');
    const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
    const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');

    const spanProcessors = [];

    if (otlpEndpoint) {
      const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
      const exporterUrl = otlpEndpoint.endsWith('/v1/traces')
        ? otlpEndpoint
        : `${otlpEndpoint.replace(/\/$/, '')}/v1/traces`;
      spanProcessors.push(
        new BatchSpanProcessor(new OTLPTraceExporter({ url: exporterUrl }))
      );
    }

    if (useConsoleExporter) {
      spanProcessors.push(new SimpleSpanProcessor(new ConsoleSpanExporter()));
    }

    const attrs = {
      'service.name': process.env.OTEL_SERVICE_NAME || 'jhoomrahi-backend',
      'deployment.environment': process.env.NODE_ENV || 'development',
    };
    const resource = typeof resourcesMod.resourceFromAttributes === 'function'
      ? resourcesMod.resourceFromAttributes(attrs)
      : new resourcesMod.Resource(attrs);

    tracerProvider = new NodeTracerProvider({
      resource,
      spanProcessors,
    });
    if (typeof tracerProvider.addSpanProcessor === 'function' && spanProcessors.length > 0) {
      // OTel v1.x NodeTracerProvider may ignore constructor spanProcessors depending on minor
      for (const sp of spanProcessors) {
        if (!tracerProvider._registeredSpanProcessors) {
          tracerProvider.addSpanProcessor(sp);
        }
      }
    }
    tracerProvider.register();

    registerInstrumentations({
      instrumentations: [
        new HttpInstrumentation({
          ignoreIncomingPaths: ['/api/v1/health'],
        }),
        new ExpressInstrumentation(),
      ],
    });

    logger.info(
      { otlpEnabled: Boolean(otlpEndpoint), consoleExporter: useConsoleExporter },
      'OpenTelemetry tracing initialized.'
    );
    return tracerProvider;
  } catch (err) {
    logger.warn({ err: err.message }, 'OpenTelemetry failed to initialize; continuing in no-op mode.');
    return null;
  }
};

const shutdownTracing = async () => {
  if (tracerProvider && typeof tracerProvider.shutdown === 'function') {
    await tracerProvider.shutdown().catch(() => {});
  }
  tracerProvider = null;
  initialized = false;
};

/**
 * Helper to wrap an async operation (e.g., Prisma query or external API call) in a trace span.
 */
const withSpan = async (name, attributes, fn) => {
  if (!otelApi?.trace) return fn();
  const tracer = otelApi.trace.getTracer(process.env.OTEL_SERVICE_NAME || 'jhoomrahi-backend');
  return tracer.startActiveSpan(name, async (span) => {
    if (attributes && typeof attributes === 'object') {
      for (const [k, v] of Object.entries(attributes)) {
        if (v !== undefined && v !== null) {
          span.setAttribute(k, String(v));
        }
      }
    }
    try {
      const result = await fn(span);
      span.setStatus({ code: otelApi.SpanStatusCode.OK });
      return result;
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: otelApi.SpanStatusCode.ERROR, message: err?.message });
      throw err;
    } finally {
      span.end();
    }
  });
};

module.exports = {
  initTracing,
  shutdownTracing,
  withSpan,
};
